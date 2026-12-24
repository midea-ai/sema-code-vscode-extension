import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import { FileChange, TokenInfo, AppProps, SelectedFile, TodoItem, Message, AgentMode, PermissionLevel, SessionMeta, ForkPreview, ImageAttachment, VscodeApi, InputSource, GoalState, GoalInputMark, BgTaskItem, BgTaskType } from './types';
import { streamingStore } from './utils/StreamingStore';
import InputBox, { InputBoxHandle } from './components/input/InputBox';
import MessageItem from './MessageItem';
import UserInputBlock from './blocks/UserInputBlock';
import { parsePasteInput, type PasteAttachment } from '../common/paste';
import GroupedToolBlock, { McpRunBlock } from './blocks/tools/GroupedToolBlock';
import GeneratedImageBlock from './blocks/tools/GeneratedImageBlock';
import SessionTabs from './components/SessionTabs';
import { AgentDialogContext, SessionActiveContext, SessionContext } from './SessionContext';

import FileChangesPanel from './components/panels/FileChangesPanel';
import TodosPanel from './components/panels/TodosPanel';
import GoalBar, { GoalBarAction } from './components/panels/GoalBar';
import BgTasksBar from './components/panels/BgTasksBar';
import GoalEditDialog from './components/ui/GoalEditDialog';
import Welcome from './components/panels/Welcome';
import { setWelcomeTipDismissedId } from './components/panels/WelcomeTip';
import DesignModeHint from './components/panels/DesignModeHint';
import PermissionDialog from './components/permission/PermissionDialog';
import AskFormDialog, { PickOptionRequestData } from './components/ui/AskFormDialog';
import PlanExitDialog from './components/ui/PlanExitDialog';
import QuickChatDialog from './components/ui/QuickChatDialog';
import ForkDialog from './components/ui/ForkDialog';
import ProcessingSpinner from './components/ui/ProcessingSpinner';
import { useT, setLang, type Language } from '../common/i18n/react';
import ModelConfigReminder from './components/ui/ModelConfigReminder';
import { shouldSuggestHandoff, HANDOFF_COMMAND } from '../../utils/handoff';
import ContextHandoffBanner from './components/ui/ContextHandoffBanner';
import { PREVIEW_MODE, getPreviewMessages, mockDialogMap, isPreviewActive } from './utils/mockMessages';
import { groupMessages, getToolName, getToolTitle } from './utils/groupMessages';
import { setPathEnv } from './utils/pathDisplay';
import VizEmbed from './blocks/VizEmbed';
import TurnNav, { turnNavItems, MIN_TURNS } from './components/TurnNav';
import { isVizPath } from '../common/viz';
import { TOOL_NAME_RUN_SHELL, TOOL_NAME_WRITE_FILE, TOOL_NAME_PATCH_FILE } from '../../utils/tool';
import PreviewDialogs from './utils/PreviewDialogs';

const normalizeBgTaskType = (raw: unknown): BgTaskType => {
    if (raw === 'SubAgent') return 'SubAgent';
    if (raw === 'MCPTool') return 'MCPTool';
    return 'RunShell';
};

interface ChatSessionProps {
    vscode: AppProps['vscode'];
    sessionId: string;
    active: boolean;
    /** 是否为 claw 远程会话（不展示上下文建议条） */
    isClaw?: boolean;
    /** 宿主是否支持语音输入（由 envInfo 下发，准确区分 Remote-SSH / 平台 / JB） */
    voiceSupported?: boolean;
    /** 上报本会话是否有待用户响应的权限/表单弹窗 */
    onWaitingChange?: (sessionId: string, waiting: boolean) => void;
}

/**
 * 单个会话视图。每个会话一个实例，自带独立 state；非 active 时隐藏但保持挂载，
 * 后台事件持续更新其内存状态。
 */
const ChatSession: React.FC<ChatSessionProps> = ({ vscode: rawVscode, sessionId, active, isClaw, voiceSupported, onWaitingChange }) => {
    const t = useT();
    // 包一层：给本会话子树发出的所有消息自动补 sessionId（未显式设置时），
    // 避免 FileChangesPanel/EditBlock 等子组件发的 showFileDiff/restore 因缺 sessionId
    // 落到后端后取不到本会话快照（diff 左侧空、恢复失败）。
    const vscode = useMemo<VscodeApi>(() => ({
        postMessage: (message: any) => {
            if (message && typeof message === 'object' && message.sessionId === undefined) {
                rawVscode.postMessage({ ...message, sessionId });
            } else {
                rawVscode.postMessage(message);
            }
        },
        getState: () => rawVscode.getState(),
        setState: (state: any) => rawVscode.setState(state),
    }), [rawVscode, sessionId]);

    const [messages, setMessages] = useState<Message[]>([]);
    const [streamingAssistantId, setStreamingAssistantId] = useState<string | null>(null);
    const [streamingToolId, setStreamingToolId] = useState<string | null>(null);
    const streamingAssistantIdRef = useRef<string | null>(null);
    const streamingToolIdRef = useRef<string | null>(null);
    const messagesRef = useRef<Message[]>([]);
    // 非激活会话只累积数据、不提交渲染；切回时按 dirty 标记补齐。
    // activeRef 在渲染期写，事件回调里读到的始终是当前会话的可见状态。
    const activeRef = useRef<boolean>(active);
    activeRef.current = active;
    const messagesDirtyRef = useRef<boolean>(false);
    const [progressMessage, setProgressMessage] = useState<string>('');
    const handoffPreview = isPreviewActive('ContextHandoffBanner');
    const [tokenInfo, setTokenInfo] = useState<TokenInfo>(handoffPreview ? mockDialogMap.ContextHandoffBanner[0].tokenInfo : { useTokens: 0, maxTokens: 0, promptTokens: 0 });
    const tokenInfoRef = useRef<TokenInfo>(tokenInfo);
    tokenInfoRef.current = tokenInfo;
    const [inputDisabled, setInputDisabled] = useState<boolean>(true);
    // null 表示用默认文案（按禁用态取「初始化中」/「请输入需求」，随语言切换），非空为宿主指定的提示
    const [inputPlaceholderMsg, setInputPlaceholderMsg] = useState<string | null>(null);
    const [processingState, setProcessingState] = useState<'idle' | 'processing'>('idle');
    const processingStateRef = useRef<'idle' | 'processing'>('idle');
    processingStateRef.current = processingState;
    /** 上下文超过 50% 一次性建议条：仅在内存按会话记录，单会话最多展示一次 */
    const [showHandoffBanner, setShowHandoffBanner] = useState<boolean>(handoffPreview);
    const handoffSuggestedRef = useRef<boolean>(false);
    const lastTurnCompletedRef = useRef<boolean>(false);
    const fileChangesPreview = isPreviewActive('FileChangesPanel');
    const [fileChanges, setFileChanges] = useState<FileChange[]>(fileChangesPreview ? (mockDialogMap.FileChangesPanel?.[0]?.changes || []) : []);
    const [todos, setTodos] = useState<TodoItem[]>(isPreviewActive('TodosPanel') ? (mockDialogMap.TodosPanel?.[0]?.todos || []) : []);
    const [modelName, setModelName] = useState<string>('');
    const [availableModels, setAvailableModels] = useState<string[]>([]);
    type DialogQueueItem =
        | { type: 'permission';  data: any; isBackground: boolean }
        | { type: 'askForm'; data: PickOptionRequestData; isBackground: boolean }
        | { type: 'planExit';    data: any; isBackground: boolean }
        | { type: 'quickchat';         data: { question: string; content: string }; isBackground: false };
    const [dialogQueue, setDialogQueue] = useState<DialogQueueItem[]>([]);
    const activeDialog = dialogQueue[0] ?? null;
    const [forkDialog, setForkDialog] = useState<{ uuid: string; preview: ForkPreview } | null>(null);
    // 长期目标（/goal）：宿主 goalUpdate 同步（session:ready 回填 / goal:update 推送）；null = 无目标
    const [goal, setGoal] = useState<GoalState | null>(null);
    const [goalEditing, setGoalEditing] = useState<boolean>(false);

    // 队列中存在权限/表单/计划弹窗时，向 App 上报本会话处于「等待用户响应」状态
    useEffect(() => {
        const waiting = dialogQueue.some(
            d => d.type === 'permission' || d.type === 'askForm' || d.type === 'planExit'
        );
        onWaitingChange?.(sessionId, waiting);
    }, [dialogQueue, sessionId, onWaitingChange]);

    /** 是否已收到过一次模型信息：未收到前不显示横幅，避免加载瞬间误报 */
    const [modelInfoLoaded, setModelInfoLoaded] = useState<boolean>(false);
    /** 用户主动关闭/点开配置后临时隐藏；模型列表一旦非空再变空会重新显示 */
    const [modelReminderDismissed, setModelReminderDismissed] = useState<boolean>(false);
    /**
     * updateModelInfo（会话级，带本会话生效模型名）/ modelUpdate（进程级，只带模型列表）统一入口。
     * 模型是会话级的：name 为 undefined 时保留当前会话模型名不动，只更新列表；列表非空时复位关闭标记。
     */
    const applyModelInfo = (name: string | undefined, list: string[] | undefined) => {
        const models = Array.isArray(list) ? list : [];
        if (name !== undefined) setModelName(name || '');
        setAvailableModels(models);
        setModelInfoLoaded(true);
        if (models.length > 0) setModelReminderDismissed(false);
    };
    const [spinnerAccumulatedSeconds, setSpinnerAccumulatedSeconds] = useState<number>(0);
    const [agentMode, setAgentMode] = useState<AgentMode>('Agent');
    const [permissionLevel, setPermissionLevel] = useState<PermissionLevel>('Ask');
    const [skipFileEditPermission, setSkipFileEditPermission] = useState<boolean>(false);
    const [thinkingEnabled, setThinkingEnabled] = useState<boolean>(true);
    const [showThinkingText, setShowThinkingText] = useState<boolean>(false);
    // 排队中的用户输入：content 为用户实际打的正文（originalInput），附件随 input:received 一并回显
    const [pendingInputs, setPendingInputs] = useState<Array<{ inputId: string; content: string; source?: InputSource; goal?: GoalInputMark; attachments?: ImageAttachment[]; pastes?: PasteAttachment[] }>>([]);
    // 用户输入预测（core input:predict 事件；空串 = 预计不会回复，清除提示）
    const [inputPrediction, setInputPrediction] = useState<string>('');
    const [runningTasks, setRunningTasks] = useState<Map<string, BgTaskItem>>(new Map());
    const [openAgentTaskId, setOpenAgentTaskId] = useState<string | null>(null);

    const outputContainerRef = useRef<HTMLDivElement>(null);
    const outputContentRef = useRef<HTMLDivElement>(null);
    const inputBoxRef = useRef<InputBoxHandle>(null);
    // 贴底跟随：state 驱动回到底部按钮显隐，ref 供 scroll/ResizeObserver 回调同步读取
    const [stick, setStick] = useState<boolean>(true);
    const stickRef = useRef<boolean>(true);
    // 内容是否超出一屏，不可滚动时不显示回到底部按钮
    const [overflow, setOverflow] = useState<boolean>(false);
    const programmaticScrollRef = useRef<boolean>(false);
    // 程序置底写的目标位置：scroll 事件里的实际值低于它，说明这次事件里合并了用户的上滑
    const programmaticTargetRef = useRef<number>(-1);
    const lastScrollTopRef = useRef<number>(0);
    // 待执行的置底帧：RO 回调只登记，真正的滚动放到下一帧做（避开与惯性滚动抢跑的那一帧）
    const stickRafRef = useRef<number>(0);
    // 上次程序置底落到的位置：RO 回调里 scrollTop 没变过，说明这次高度变化与用户滑动无关
    const snapTopRef = useRef<number>(0);
    const spinnerStartTimeRef = useRef<number>(0);
    const runningTasksRef = useRef(runningTasks);
    // 代码高亮观察器：只高亮进入视口（含约一屏的预取边距）的代码块
    const hljsObserverRef = useRef<IntersectionObserver | null>(null);
    // 历史整体灌入后待预热：让所有消息先完整布局一次，content-visibility:auto 才能记住真实高度
    const primePendingRef = useRef<boolean>(false);
    const forkReqRef = useRef<string | null>(null);
    const branchReqRef = useRef<string | null>(null);

    /** 消息列表的唯一提交出口：非激活会话只记 dirty，切回时统一刷新 */
    const commitMessages = () => {
        if (activeRef.current) {
            messagesDirtyRef.current = false;
            setMessages([...messagesRef.current]);
        } else {
            messagesDirtyRef.current = true;
        }
    };

    const handleAgentModalClose = useCallback(() => setOpenAgentTaskId(null), []);

    // 弹窗信号只给子代理块订阅：权限弹窗开合不再让整个消息列表重建
    const agentDialogSignal = useMemo(
        () => ({
            forceClose: !!activeDialog,
            openTaskId: activeDialog ? null : openAgentTaskId,
            onClose: handleAgentModalClose,
        }),
        [activeDialog, openAgentTaskId, handleAgentModalClose]
    );

    // 点击用户输入块的 Fork 角标：先取预览，收到 forkPreviewResult 后再开弹窗。
    // 仅 idle 时按钮可点（UserInputBlock 已用 canFork 拦截），这里只负责发起预览请求。
    const handleFork = useCallback((uuid: string) => {
        const reqId = `fork-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        forkReqRef.current = reqId;
        vscode.postMessage({ type: 'getForkPreview', sessionId, uuid, reqId });
    }, [sessionId, vscode]);

    // 点击 AI 回复下的「分支到新聊天」：core 复制截至该轮的历史到新会话，扩展侧以新 tab 打开。
    // 锚点取被点消息之后的第一条用户输入（core branch 语义：截到该用户输入之前）；
    // 最后一轮无后续用户输入，不传锚点即全量复制。
    // 新 tab 由 sessionOpened 打开、失败由 sessionCreateFailed 提示，这里只做防重复点击。
    const handleBranch = useCallback((messageId: string) => {
        if (branchReqRef.current) return;
        const clickedIndex = messages.findIndex(m => m.id === messageId);
        if (clickedIndex < 0) return;
        // 轮内注入的输入不是独立消息、不能当截断点，跳过它取下一轮真正的用户输入
        // （注入后被中断的轮，按钮所在的最后一段正文在注入气泡之前）
        const nextUser = messages.slice(clickedIndex + 1).find(m => m.type === 'user' && !m.injected);
        // 锚点用 uuid（== core inputId）；中间轮次的按钮仅在下一轮用户输入有 uuid 时展示，
        // 这里兜底：有下一轮却拿不到锚点时不发起，避免误发全量分支
        if (nextUser && !nextUser.uuid) return;
        const reqId = `branch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        branchReqRef.current = reqId;
        vscode.postMessage({ type: 'branchSession', sessionId, reqId, beforeMessageUuid: nextUser?.uuid });
    }, [sessionId, vscode, messages]);

    useEffect(() => {
        const handleMessage = (event: MessageEvent) => {
            const message = event.data;
            // 仅处理本会话的消息；进程级消息（无 sessionId）所有会话均可处理
            if (message.sessionId && message.sessionId !== sessionId) return;

            switch (message.type) {
                case 'updateContent':
                    streamingStore.clear(sessionId);
                    streamingAssistantIdRef.current = null;
                    streamingToolIdRef.current = null;
                    setStreamingAssistantId(null);
                    setStreamingToolId(null);
                    messagesRef.current = (message.messages || []).slice();
                    primePendingRef.current = true;
                    commitMessages();
                    break;
                case 'appendMessages': {
                    const newMsgs = message.messages || [];
                    messagesRef.current = [...messagesRef.current, ...newMsgs];
                    commitMessages();
                    break;
                }
                case 'updateMessage': {
                    const updateIdx = messagesRef.current.findIndex(m => m.id === message.id);
                    if (updateIdx >= 0) {
                        messagesRef.current[updateIdx] = { ...messagesRef.current[updateIdx], content: message.content };
                        commitMessages();
                    }
                    if (streamingToolIdRef.current === message.id) {
                        streamingToolIdRef.current = null;
                        setStreamingToolId(null);
                    }
                    // 工具已完成，释放它的流式缓存（最终内容已在 content 里）
                    streamingStore.release(sessionId, message.id);
                    break;
                }
                case 'chunkUpdate': {
                    streamingStore.emitText(sessionId, message.id, { contentDelta: message.contentDelta, reasoningDelta: message.reasoningDelta });
                    if (message.contentDelta !== undefined && streamingAssistantIdRef.current !== message.id) {
                        streamingAssistantIdRef.current = message.id;
                        // 后台会话不切流式渲染，缓冲继续累积，切回时由 active effect 恢复
                        if (activeRef.current) setStreamingAssistantId(message.id);
                    }
                    break;
                }
                case 'completeUpdate': {
                    const msgIndex = messagesRef.current.findIndex(m => m.id === message.id);
                    if (msgIndex >= 0) {
                        const msg = messagesRef.current[msgIndex];
                        messagesRef.current[msgIndex] = {
                            ...msg,
                            ...(message.content !== undefined && { content: message.content }),
                            ...(message.reasoning !== undefined && { reasoning: message.reasoning })
                        };
                    }
                    streamingAssistantIdRef.current = null;
                    setStreamingAssistantId(null);
                    // 消息已完成，最终内容走 props；释放流式缓存，避免长会话里一直挂着已完成消息的全文
                    streamingStore.release(sessionId, message.id);
                    commitMessages();
                    break;
                }
                case 'toolChunkUpdate': {
                    streamingStore.emitTool(sessionId, message.id, message.contentDelta || '');
                    if (streamingToolIdRef.current !== message.id) {
                        streamingToolIdRef.current = message.id;
                        if (activeRef.current) setStreamingToolId(message.id);
                    }
                    break;
                }
                case 'showProgress':
                    setProgressMessage(message.message);
                    break;
                case 'stateUpdate':
                    processingStateRef.current = message.state;
                    setProcessingState(message.state);
                    if (message.state === 'processing') {
                        lastTurnCompletedRef.current = false;
                        setShowHandoffBanner(false);
                    } else {
                        lastTurnCompletedRef.current = !!message.turnCompleted;
                        if (
                            message.turnCompleted
                            && !isClaw
                            && !handoffSuggestedRef.current
                            && shouldSuggestHandoff(tokenInfoRef.current)
                        ) {
                            handoffSuggestedRef.current = true;
                            setShowHandoffBanner(true);
                        }
                    }
                    break;
                case 'updateTokenInfo':
                    // 预览模式下保持 mock 的 tokenInfo，不被宿主真实用量覆盖
                    if (handoffPreview) break;
                    tokenInfoRef.current = message.tokenInfo;
                    setTokenInfo(message.tokenInfo);
                    if (
                        processingStateRef.current === 'idle'
                        && lastTurnCompletedRef.current
                        && !isClaw
                        && !handoffSuggestedRef.current
                        && shouldSuggestHandoff(message.tokenInfo)
                    ) {
                        handoffSuggestedRef.current = true;
                        setShowHandoffBanner(true);
                    }
                    break;
                case 'enableInput':
                    setInputDisabled(false);
                    setInputPlaceholderMsg(null);
                    vscode.postMessage({ type: 'requestSystemConfig' });
                    break;
                case 'disableInput':
                    setInputDisabled(true);
                    setInputPlaceholderMsg(message.message || null);
                    break;
                // 文件变更整表来自宿主（core 会话基线查询），前端不再自行拼条目
                case 'fileChanges':
                    // 预览模式下保持 mock 的文件变更，不被宿主真实基线覆盖
                    if (fileChangesPreview) break;
                    setFileChanges(Array.isArray(message.changes) ? message.changes : []);
                    break;
                case 'clearFileChanges':
                    if (fileChangesPreview) break;
                    setFileChanges([]);
                    break;
                case 'todosUpdate':
                    if (Array.isArray(message.todos)) {
                        setTodos(message.todos);
                    }
                    break;
                case 'clearTodos':
                    setTodos([]);
                    break;
                case 'goalUpdate':
                    setGoal(message.goal ?? null);
                    // 目标被清除 / 完成后编辑弹窗没有对象，直接关掉
                    if (!message.goal || message.goal.status === 'completed') setGoalEditing(false);
                    break;
                case 'updateModelInfo':
                    applyModelInfo(message.modelName, message.availableModels);
                    break;
                case 'modelUpdate':
                    // 进程级：data.modelName 是全局主模型指针，不是本会话生效模型，这里只取列表
                    if (message.data) {
                        applyModelInfo(undefined, message.data.modelList);
                    }
                    break;
                case 'toolPermissionRequest':
                    if (message.data) {
                        setOpenAgentTaskId(null);
                        setDialogQueue(prev => [...prev, { type: 'permission', data: message.data, isBackground: runningTasksRef.current.has(message.data.agentId) }]);
                    }
                    break;
                case 'closePermissionPanel':
                    setDialogQueue(prev => prev.filter(d => d.type !== 'permission' || (!!message.foregroundOnly && d.isBackground)));
                    break;
                case 'askFormRequest':
                    if (message.data) {
                        setOpenAgentTaskId(null);
                        setDialogQueue(prev => [...prev, { type: 'askForm', data: message.data, isBackground: runningTasksRef.current.has(message.data.agentId) }]);
                    }
                    break;
                case 'closeAskFormPanel':
                    setDialogQueue(prev => prev.filter(d => d.type !== 'askForm' || (!!message.foregroundOnly && d.isBackground)));
                    break;
                case 'planExitRequest':
                    if (message.data) {
                        setOpenAgentTaskId(null);
                        setDialogQueue(prev => [...prev, { type: 'planExit', data: message.data, isBackground: false }]);
                    }
                    break;
                case 'closePlanExitPanel':
                    setDialogQueue(prev => prev.filter(d => d.type !== 'planExit'));
                    break;
                case 'resetTokenInfo':
                    tokenInfoRef.current = { useTokens: 0, maxTokens: 0, promptTokens: 0 };
                    setTokenInfo({ useTokens: 0, maxTokens: 0, promptTokens: 0 });
                    setShowHandoffBanner(false);
                    lastTurnCompletedRef.current = false;
                    handoffSuggestedRef.current = false;
                    break;
                case 'agentModeUpdate':
                    if (message.mode) {
                        setAgentMode(message.mode);
                    }
                    break;
                case 'systemConfigUpdate':
                    if (typeof message.lang === 'string') {
                        setLang(message.lang);
                    }
                    if (typeof message.skipFileEditPermission === 'boolean') {
                        setSkipFileEditPermission(message.skipFileEditPermission);
                    }
                    if (typeof message.thinking === 'boolean') {
                        setThinkingEnabled(message.thinking);
                    }
                    if (typeof message.showThinkingText === 'boolean') {
                        setShowThinkingText(message.showThinkingText);
                    }
                    if (typeof message.welcomeTipDismissedId === 'string') {
                        setWelcomeTipDismissedId(message.welcomeTipDismissedId);
                    }
                    break;
                case 'permissionLevelUpdate':
                    if (message.level) {
                        setPermissionLevel(message.level);
                    }
                    break;
                case 'inputReceived':
                    if (message.data) {
                        setPendingInputs(prev => [...prev, {
                            inputId: message.data.inputId,
                            // originalInput 存在就用它（空串 = 只有粘贴附件没打字），缺省才退回完整 input
                            content: message.data.originalInput ?? message.data.input ?? '',
                            source: message.data.source,
                            goal: message.data.goal,
                            attachments: Array.isArray(message.data.attachments) && message.data.attachments.length > 0 ? message.data.attachments : undefined,
                            pastes: parsePasteInput(message.data.input),
                        }]);
                    }
                    break;
                case 'inputProcessing':
                    if (message.data) {
                        setPendingInputs(prev => prev.filter(p => p.inputId !== message.data.inputId));
                    }
                    // 新一轮输入开始处理，上一轮的预测已过期
                    setInputPrediction('');
                    break;
                case 'inputPredict':
                    setInputPrediction(message.data?.prediction || '');
                    break;
                case 'inputRetracted': {
                    // 输入撤销：宿主已从历史里删掉这条输入和本轮已流出的思考，这里同步删气泡并把原文放回输入框
                    const removedIds = new Set<string>(Array.isArray(message.removedIds) ? message.removedIds : []);
                    if (removedIds.size > 0) {
                        messagesRef.current = messagesRef.current.filter(m => !removedIds.has(m.id));
                        commitMessages();
                        if (streamingAssistantIdRef.current && removedIds.has(streamingAssistantIdRef.current)) {
                            streamingAssistantIdRef.current = null;
                            setStreamingAssistantId(null);
                        }
                    }
                    const retractedText = typeof message.text === 'string' ? message.text : '';
                    const hasAttachments = Array.isArray(message.attachments) && message.attachments.length > 0;
                    const hasPastes = Array.isArray(message.pastes) && message.pastes.length > 0;
                    if (retractedText || hasAttachments || hasPastes) {
                        inputBoxRef.current?.prependText(retractedText, message.attachments, message.pastes);
                    }
                    break;
                }
                case 'clearPendingInputs':
                    setPendingInputs([]);
                    break;
                case 'taskStart':
                    if (message.data) {
                        setRunningTasks(prev => {
                            const next = new Map(prev);
                            next.set(message.data.taskId, {
                                taskId: message.data.taskId,
                                filepath: message.data.filepath,
                                command: message.data.command,
                                type: normalizeBgTaskType(message.data.type),
                                agentType: message.data.agentType,
                                startTime: message.data.startTime || Date.now(),
                            });
                            return next;
                        });
                        // 前台子代理在挂着权限/问答弹窗时转后台：同步标记 isBackground，避免后续主对话中断误关
                        setDialogQueue(prev => prev.some(d => !d.isBackground && d.data?.agentId === message.data.taskId)
                            ? prev.map(d => d.data?.agentId === message.data.taskId ? { ...d, isBackground: true } : d)
                            : prev);
                    }
                    break;
                case 'taskEnd':
                    if (message.data) {
                        setRunningTasks(prev => {
                            const next = new Map(prev);
                            next.delete(message.data.taskId);
                            return next;
                        });
                        // 后台子代理结束/被手动停止时清理其残留弹窗
                        setDialogQueue(prev => prev.some(d => d.data?.agentId === message.data.taskId)
                            ? prev.filter(d => d.data?.agentId !== message.data.taskId)
                            : prev);
                    }
                    break;
                case 'quickchatResponse':
                    if (message.data) {
                        setDialogQueue(prev => [{ type: 'quickchat', data: message.data, isBackground: false as const }, ...prev]);
                    }
                    break;
                case 'openAgentDetail':
                    if (message.taskId) {
                        setOpenAgentTaskId(message.taskId);
                    }
                    break;
                case 'forkPreviewResult':
                    // 仅处理最新一次预览请求，旧响应丢弃
                    if (message.reqId && message.reqId === forkReqRef.current) {
                        forkReqRef.current = null;
                        if (message.error || !message.preview) {
                            console.error('[fork] preview failed:', message.error);
                        } else {
                            setForkDialog({ uuid: message.preview.messageUuid, preview: message.preview });
                        }
                    }
                    break;
                case 'forkResult': {
                    setForkDialog(null);
                    const result = message.result;
                    if (!result || !result.ok) {
                        console.error('[fork] fork failed:', result?.error);
                        break;
                    }
                    // 1) 截断对话：移除该用户消息及其之后的所有消息
                    const forkUuid = message.uuid;
                    const idx = messagesRef.current.findIndex(m => m.uuid === forkUuid);
                    if (idx >= 0) {
                        const originalContent = messagesRef.current[idx]?.content;
                        const originalAttachments = messagesRef.current[idx]?.attachments;
                        const originalPastes = messagesRef.current[idx]?.pastes;
                        messagesRef.current = messagesRef.current.slice(0, idx);
                        commitMessages();
                        // 回填原输入（文本 + 图片 + 长文粘贴附件），方便用户改了重发；纯附件无文字也要回填
                        const originalText = typeof originalContent === 'string' ? originalContent : '';
                        if (originalText || (originalAttachments && originalAttachments.length > 0) || (originalPastes && originalPastes.length > 0)) {
                            inputBoxRef.current?.setText(originalText, originalAttachments, originalPastes);
                        }
                    }
                    // 2) 文件回滚：core 已按截断后的记录更新基线，面板重新拉整表（restoreFiles=false 也刷新）
                    vscode.postMessage({ type: 'requestFileChanges', sessionId });
                    // 3) todos：core 回档后会重发 todos:update，前端 todosUpdate 已整体替换，无需处理
                    break;
                }
                case 'branchResult':
                    if (message.reqId && message.reqId === branchReqRef.current) {
                        branchReqRef.current = null;
                        if (!message.ok) {
                            console.error('[branch] branch failed:', message.error);
                        }
                    }
                    break;
            }
        };

        window.addEventListener('message', handleMessage);

        // 消息监听器就位后，通知后端本会话视图已挂载，回放当前状态
        vscode.postMessage({ type: 'webviewSessionReady', sessionId });
        // 文件变更面板以 core 的会话基线为准：挂载即拉一次整表，不依赖历史工具块重放
        vscode.postMessage({ type: 'requestFileChanges', sessionId });
        vscode.postMessage({ type: 'requestModelInfo' });
        vscode.postMessage({ type: 'requestSystemConfig' });

        return () => {
            window.removeEventListener('message', handleMessage);
        };
    }, [sessionId]);

    useEffect(() => { runningTasksRef.current = runningTasks; }, [runningTasks]);

    // 会话切走（新建/切换 tab）时清掉外部触发的子代理详情，弹窗本体由 SessionActiveContext 关闭；
    // 同时停掉流式正文渲染（缓冲继续累积），切回时补齐后台跳过的结构更新并恢复流式标记。
    useEffect(() => {
        if (!active) {
            setOpenAgentTaskId(null);
            setStreamingAssistantId(null);
            setStreamingToolId(null);
            return;
        }
        if (messagesDirtyRef.current) {
            messagesDirtyRef.current = false;
            setMessages([...messagesRef.current]);
        }
        if (streamingAssistantIdRef.current) setStreamingAssistantId(streamingAssistantIdRef.current);
        if (streamingToolIdRef.current) setStreamingToolId(streamingToolIdRef.current);
    }, [active]);

    const isSpinnerVisible = processingState === 'processing' && !progressMessage && !activeDialog;

    useEffect(() => {
        if (isSpinnerVisible) {
            spinnerStartTimeRef.current = Date.now();
        } else {
            if (spinnerStartTimeRef.current > 0) {
                const elapsed = Math.floor((Date.now() - spinnerStartTimeRef.current) / 1000);
                setSpinnerAccumulatedSeconds(prev => prev + elapsed);
                spinnerStartTimeRef.current = 0;
            }
        }
    }, [isSpinnerVisible]);

    // 高亮观察器随容器建立一次；不可见区域（content-visibility 跳过布局）的代码块不会被回调
    useEffect(() => {
        const container = outputContainerRef.current;
        if (!container || typeof IntersectionObserver === 'undefined') return;
        const io = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                io.unobserve(entry.target);
                const code = entry.target as HTMLElement;
                if (window.hljs && !code.classList.contains('hljs')) {
                    window.hljs.highlightElement(code);
                }
            }
        }, { root: container, rootMargin: '800px 0px' });
        hljsObserverRef.current = io;
        return () => {
            io.disconnect();
            hljsObserverRef.current = null;
        };
    }, []);

    // 只把新出现的代码块交给观察器：data 标记保证同一块不会重复入队；
    // 依赖里带上流式标记，回复结束时新增的代码块能立即被纳入（不必等下一条消息）
    useEffect(() => {
        const container = outputContainerRef.current;
        const io = hljsObserverRef.current;
        if (!container || !io || !active) return;
        container.querySelectorAll('pre code:not([data-hljs-observed])').forEach((block) => {
            block.setAttribute('data-hljs-observed', '1');
            io.observe(block);
        });
    }, [messages, streamingAssistantId, active]);

    useEffect(() => {
        if (PREVIEW_MODE && window.hljs && outputContainerRef.current) {
            outputContainerRef.current.querySelectorAll('pre code:not(.hljs)').forEach((block) => {
                window.hljs.highlightElement(block);
            });
        }
    }, []);

    useEffect(() => {
        if (activeDialog && outputContainerRef.current) {
            setTimeout(() => {
                if (outputContainerRef.current) {
                    doScrollToBottom();
                    if (activeDialog.type === 'permission' && window.hljs) {
                        outputContainerRef.current.querySelectorAll('pre code').forEach((block) => {
                            if (!block.classList.contains('hljs')) {
                                window.hljs.highlightElement(block);
                            }
                        });
                    }
                }
            }, 50);
        }
    }, [activeDialog]);

    const setStickState = (v: boolean) => {
        stickRef.current = v;
        setStick(v);
    };

    // 程序触发的置底：打标志位让 scroll 监听区分“程序滚的”和“用户滚的”。
    // 目标位置取赋值后读回的真实钳位值，避免高分屏/非 100% 缩放下的亚像素取整差被误判为用户上滑。
    const doScrollToBottom = () => {
        const el = outputContainerRef.current;
        if (!el) return;
        if (stickRafRef.current) {
            cancelAnimationFrame(stickRafRef.current);
            stickRafRef.current = 0;
        }
        const prevTop = el.scrollTop;
        el.scrollTop = el.scrollHeight;
        const nextTop = el.scrollTop;
        snapTopRef.current = nextTop;   // 读回钳位后的实际位置
        // 只有实际产生了位移才会触发异步 scroll 事件；原地赋值不能留标志位，否则会吞掉下一次用户滚动
        if (nextTop !== prevTop) {
            programmaticScrollRef.current = true;
            programmaticTargetRef.current = nextTop;
        }
    };

    // 内容变矮（如新开一轮时上一轮工具块/diff 折叠、BashBlock 收起）或容器变高（如输入框清空变矮、提示条隐藏）时，
    // 即使 overflow-anchor: none，浏览器仍会把 scrollTop 向下钳位并排队一个异步 scroll 事件。
    // 若在下一帧 scroll 事件派发前又有新内容撑高（如 ProcessingSpinner 挂载或流式输出），
    // handleScroll 会拿旧的 lastScrollTop / programmaticTarget 误判为用户上滑。
    // 贴底期间只要此时确实紧贴底部（dist <= 2），立即将各基准位置同步到当前钳位值。
    const syncClampedScroll = () => {
        const el = outputContainerRef.current;
        if (!el || !stickRef.current || !activeRef.current || el.clientHeight === 0) return;
        const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
        const top = el.scrollTop;
        if (maxTop - top <= 2) {
            snapTopRef.current = top;
            lastScrollTopRef.current = top;
            if (programmaticScrollRef.current) {
                programmaticTargetRef.current = Math.min(programmaticTargetRef.current, top);
            }
        }
    };

    const scrollToBottom = () => {
        if (stickRef.current) {
            doScrollToBottom();
        }
    };

    // 用户点击回到底部：置底并恢复贴底跟随
    const handleScrollBottomClick = () => {
        doScrollToBottom();
        setStickState(true);
    };

    // 置底由内容/视口尺寸变化驱动（流式 setState commit、hljs 高亮、iframe 加载、面板展开都会改高度），
    // ResizeObserver 在 layout 之后回调，此时 scrollHeight 已是新值，不会像事件里同步置底那样慢一拍。
    // 但滚轮/惯性位移由合成器先落地、主线程的 scroll 回调晚一帧，那一帧里 stick 还是旧的 true，
    // 立刻置底就会和用户正在进行的快滑抢跑（表现为上滑后被回弹一小截）。
    // 所以：位置还停在上次置底处（高度变化与滑动无关）时当帧置底，首帧/切会话不会闪顶部；
    // 位置变了则推到下一帧，那时本帧的 scroll 已派发、stick 是最新的，再决定要不要贴底。
    useEffect(() => {
        const container = outputContainerRef.current;
        const content = outputContentRef.current;
        if (!container || !content) return;

        const onResize = () => {
            if (!activeRef.current || container.clientHeight === 0) return;
            const canScroll = container.scrollHeight - container.clientHeight > 1;
            setOverflow(canScroll);
            if (!stickRef.current) return;
            // 先于 !canScroll 同步钳位基准：内容折叠后即使缩回一屏以内，scrollTop 已被钳位到 0，
            // 若不更新 lastScrollTop，下一帧前新内容再次撑出滚动条时仍会被误判为上滑
            syncClampedScroll();
            if (!canScroll) return;
            if (Math.abs(container.scrollTop - snapTopRef.current) <= 1) {
                doScrollToBottom();
                return;
            }
            if (stickRafRef.current) return;
            stickRafRef.current = requestAnimationFrame(() => {
                stickRafRef.current = 0;
                if (stickRef.current) doScrollToBottom();
            });
        };
        const ro = new ResizeObserver(onResize);
        ro.observe(container);
        ro.observe(content);
        return () => {
            ro.disconnect();
            cancelAnimationFrame(stickRafRef.current);
            stickRafRef.current = 0;
        };
    }, []);

    // 历史加载预热：.msg-wrap 是 content-visibility:auto，视口外消息只按 80px 占位，首次滚上去时逐条撑到真实高度造成跳动。
    // 整体灌入后临时让所有消息完整布局（is-priming），contain-intrinsic-size:auto 记住真实高度后再切回跳过。
    // useLayoutEffect 保证首帧布局就带着 class；保留两帧，折叠块 ResizeObserver 测量后补的“展开”行也计入记住的高度。
    // 会话非 active 时 display:none 不布局，推迟到切回时再预热。
    // 预热窗口不随 messages 变化中断（恢复会话后紧接着的 chunkUpdate 不应截断），只在卸载时清理。
    const primeRafRef = useRef<number>(0);
    useLayoutEffect(() => {
        const content = outputContentRef.current;
        if (!primePendingRef.current || !active || !content) return;
        primePendingRef.current = false;
        cancelAnimationFrame(primeRafRef.current);
        content.classList.add('is-priming');
        primeRafRef.current = requestAnimationFrame(() => {
            primeRafRef.current = requestAnimationFrame(() => {
                primeRafRef.current = requestAnimationFrame(() => content.classList.remove('is-priming'));
            });
        });
    }, [messages, active]);
    useEffect(() => () => cancelAnimationFrame(primeRafRef.current), []);

    // 子组件（如 UserInputBlock）的 useLayoutEffect 同步测量高度会触发强制布局并导致 scrollTop 钳位；
    // 若同帧紧接着有新提交（如 ProcessingSpinner 挂载）再撑高内容，等到 ResizeObserver 时 dist 已大于 2。
    // 在父层 useLayoutEffect 立即补一次钳位基准同步，避免跨提交竞态。
    useLayoutEffect(() => {
        syncClampedScroll();
    }, [messages, pendingInputs, processingState, progressMessage, activeDialog, streamingAssistantId, streamingToolId, showHandoffBanner, goal, runningTasks, todos, fileChanges, active]);

    // 贴底判定按滚动方向：向上滚立即离底，不设距离阈值（流式高频置底时小步上滑会被反复拽回）；
    // 向下滚到底部附近恢复贴底。dist>2 排除 macOS 橡皮筋回弹、高分屏缩放亚像素误差与内容缩短时的 scrollTop 钳位。
    useEffect(() => {
        const container = outputContainerRef.current;
        if (!container) return;

        const handleScroll = () => {
            const top = container.scrollTop;
            const up = top < lastScrollTopRef.current;
            lastScrollTopRef.current = top;
            if (programmaticScrollRef.current) {
                programmaticScrollRef.current = false;
                // 程序置底和用户上滑经常合并成同一个 scroll 事件。整帧吞掉会让 stick 保持 true、
                // 下一帧又被拽回底部；scrollTop 低于置底目标值就说明混进了用户的上滑，按上滑处理。
                if (top < programmaticTargetRef.current - 1
                    && container.scrollHeight - top - container.clientHeight > 2) {
                    setStickState(false);
                }
                return;
            }
            const dist = container.scrollHeight - top - container.clientHeight;
            if (up && dist > 2) {
                setStickState(false);
            } else if (!up && dist < 80) {
                setStickState(true);
            }
        };

        // wheel 在 scroll 事件之前触发,能在流式置底与用户滚动合并成一次 scroll 事件时保住用户的上划意图
        const handleWheel = (e: WheelEvent) => {
            if (e.deltaY < 0 && container.scrollHeight - container.clientHeight > 1) {
                setStickState(false);
            }
        };

        container.addEventListener('scroll', handleScroll, { passive: true });
        container.addEventListener('wheel', handleWheel, { passive: true });
        return () => {
            container.removeEventListener('scroll', handleScroll);
            container.removeEventListener('wheel', handleWheel);
        };
    }, []);

    const handleSend = (text: string, files: SelectedFile[], attachments: ImageAttachment[] = [], pastes: PasteAttachment[] = []) => {
        setStickState(true);
        doScrollToBottom();
        setInputPrediction('');
        setShowHandoffBanner(false);
        if (processingState !== 'processing') {
            setSpinnerAccumulatedSeconds(0);
            spinnerStartTimeRef.current = 0;
        }
        vscode.postMessage({
            type: 'sendInput',
            sessionId,
            text: text,
            files: files,
            attachments: attachments,
            pastes: pastes.length ? pastes : undefined
        });
    };

    const handleStop = () => {
        for (const item of dialogQueue) {
            if (!item.isBackground && item.type === 'permission') {
                vscode.postMessage({
                    type: 'insertPermissionRequest',
                    sessionId,
                    permissionData: {
                        agentId: item.data?.agentId || '',
                        toolName: item.data?.toolName || 'Unknown',
                        title: item.data?.title || '',
                        content: item.data?.content || '',
                        action: 'interrupted'
                    }
                });
            }
        }

        vscode.postMessage({ type: 'interrupt', sessionId });

        setTimeout(() => {
            inputBoxRef.current?.focus();
        }, 50);
    };

    const handleBashPermission = (action: string) => {
        const permData = activeDialog?.data;

        if (action !== 'agree' && action !== 'allow') {
            vscode.postMessage({
                type: 'insertPermissionRequest',
                sessionId,
                permissionData: {
                    agentId: permData?.agentId || '',
                    toolName: permData?.toolName || 'Unknown',
                    title: permData?.title || '',
                    content: permData?.content || '',
                    action: 'refuse',
                    refuseMessage: action !== 'refuse' ? action : undefined
                }
            });
        }

        setDialogQueue(prev => prev.slice(1));

        vscode.postMessage({
            type: 'toolPermissionResponse',
            sessionId,
            response: {
                toolId: permData?.toolId || '',
                toolName: permData?.toolName || TOOL_NAME_RUN_SHELL,
                selected: action
            }
        });

        if (action === 'refuse') {
            setTimeout(() => {
                inputBoxRef.current?.focus();
            }, 50);
        }
    };

    const handleCloseModelConfigReminder = () => {
        setModelReminderDismissed(true);
    };

    // 只打开配置页，不关闭提示卡片：卡片按模型列表实时派生，加好模型后自动消失；未加模型切回来时仍应可见
    const handleOpenConfig = () => {
        vscode.postMessage({ type: 'openConfig' });
    };

    const handleLanguageChange = (lang: Language) => {
        // 与配置页一致：先即时刷新当前 webview，再交给宿主持久化并同步其他面板。
        setLang(lang);
        vscode.postMessage({ type: 'updateLanguage', lang });
    };

    /** 未配置模型提示卡片：模型列表为空且未被用户关闭时显示，文案由组件自取 */
    const showModelReminder = modelInfoLoaded && availableModels.length === 0 && !modelReminderDismissed;
    const inputPlaceholder = inputPlaceholderMsg ?? (inputDisabled ? t('chat.initializing') : t('chat.inputPlaceholder'));

    // Design 与 Agent/Plan 完全分开：Design 会话一律不能切出；
    // 已有消息的 Agent/Plan 会话切 Design 时新开会话，当前会话模式不变（空会话原地切）
    const agentModeLocked = agentMode === 'Design';
    const handleAgentModeChange = (mode: AgentMode) => {
        if (agentModeLocked || mode === agentMode) return;
        if (mode === 'Design' && messages.length > 0) {
            vscode.postMessage({ type: 'createSession', mode: 'Design' });
            return;
        }
        setAgentMode(mode);
        vscode.postMessage({
            type: 'updateAgentMode',
            sessionId,
            mode: mode
        });
    };

    const handlePermissionLevelChange = (level: PermissionLevel) => {
        setPermissionLevel(level);
        vscode.postMessage({
            type: 'updatePermissionLevel',
            sessionId,
            level
        });
    };

    // 提交 / 跳过后表单即消失，不回插面板：回答文本由 ask_form 工具记录（「用户已回应」行）承载
    const sealAskForm = (answers: string) => {
        if (!activeDialog || activeDialog.type !== 'askForm') return;
        const askData = activeDialog.data;

        setDialogQueue(prev => prev.slice(1));

        vscode.postMessage({
            type: 'askFormResponse',
            sessionId,
            response: {
                agentId: askData.agentId || '',
                answers,
            }
        });
    };

    const handleAskFormSubmit = (answers: string) => {
        sealAskForm(answers);
    };

    const handleAskFormSkip = (answers: string) => {
        sealAskForm(answers);
    };

    const handlePlanExitSubmit = (selected: 'startEditing' | 'clearContextAndStart') => {
        const exitData = activeDialog?.data;

        setDialogQueue(prev => prev.slice(1));

        vscode.postMessage({
            type: 'planExitResponse',
            sessionId,
            response: {
                agentId: exitData?.agentId || '',
                selected: selected
            }
        });
    };

    // 清空不在消息流留记录；这里过滤掉旧存档里遗留的 '/clear' 用户气泡与 system clear
    const visibleMessages = useMemo(() => messages.filter(m =>
        !((m.type === 'user' && m.content === '/clear')
        || (m.type === 'system' && m.content?.type === 'clear'))
    ), [messages]);

    const renderedContent = useMemo(() => {
        const shouldShowThinkingText = thinkingEnabled && showThinkingText;

        // 本轮新建/修改的可视化产物（attachments/<uuid>/*.html）：轮次结束后在消息末尾内联嵌入（避免半成品页面）
        const vizPathsOf = (items: Message[]): string[] => {
            const out: string[] = [];
            for (const message of items) {
                if (message.type !== 'tool') continue;
                const name = getToolName(message);
                if (name !== TOOL_NAME_WRITE_FILE && name !== TOOL_NAME_PATCH_FILE) continue;
                const p = getToolTitle(message);
                if (p && isVizPath(p) && !out.includes(p)) out.push(p);
            }
            return out;
        };
        const renderVizEmbeds = (paths: string[]) => paths.map(p => (
            <div key={`viz:${p}`} className="msg-wrap">
                <VizEmbed path={p} vscode={vscode} />
            </div>
        ));

        if (visibleMessages.length === 0) {
            if (PREVIEW_MODE) {
                return groupMessages(getPreviewMessages(), { showThinkingText: shouldShowThinkingText }).map((item) => {
                    if (item.kind === 'group') {
                        return (
                            <div key={item.id} className="msg-wrap">
                                <GroupedToolBlock messages={item.messages} vscode={vscode} />
                            </div>
                        );
                    }
                    if (item.kind === 'genImage') {
                        return (
                            <div key={item.id} className="msg-wrap">
                                <GeneratedImageBlock contents={item.messages.map(m => m.content)} vscode={vscode} />
                            </div>
                        );
                    }
                    if (item.kind === 'mcpRun') {
                        return (
                            <div key={item.id} className="msg-wrap">
                                <McpRunBlock server={item.server} messages={item.messages} />
                            </div>
                        );
                    }

                    return (
                        <div key={item.message.id} className="msg-wrap">
                            <MessageItem
                                message={item.message}
                                vscode={vscode}
                                streamingAssistantId={null}
                                streamingToolId={null}
                                showThinkingText={shouldShowThinkingText}
                            />
                        </div>
                    );
                });
            }
            if (modelName && availableModels.length > 0 && processingState !== 'processing') {
                if (agentMode === 'Design') {
                    return <DesignModeHint />;
                }
                return <Welcome vscode={vscode} />;
            }
            return null;
        }

        // 末尾的「仅思考、无正文」assistant 消息不算最后一个块：
        // Bash 块保持展开，直到出现正文或新的工具块才折叠
        let lastMessageId = '';
        for (let i = visibleMessages.length - 1; i >= 0; i--) {
            const m = visibleMessages[i];
            if (m.type === 'assistant') {
                const hasContent = streamingAssistantId === m.id
                    || !!(m.content?.content && m.content.content.trim());
                if (!hasContent) continue;
            }
            lastMessageId = m.id;
            break;
        }

        // 按「轮次」分组：每条用户输入开启一组，后续消息归入同组。
        // 用户输入在组内 position:sticky 吸顶，被下一组顶替。
        // 目标自动续轮没有气泡本体，不单开一轮：并入上一组，上一条用户 / 定时任务输入的吸顶在续轮期间继续有效。
        // 运行中轮内注入的输入同样不开新轮（模型在同一轮里接着跑）：气泡留在注入位置并入所在组，本轮开头的输入继续吸顶
        const isGoalRound = (m: Message) => m.type === 'user' && m.source === 'goal' && m.goal?.action === 'round';
        const groups: Array<{ key: string; items: Message[] }> = [];
        visibleMessages.forEach((message) => {
            if ((message.type === 'user' && !isGoalRound(message) && !message.injected) || groups.length === 0) {
                groups.push({ key: message.id, items: [] });
            }
            groups[groups.length - 1].items.push(message);
        });

        // 「分支到新聊天」挂在每一轮最后一条有正文的 assistant 消息上，且会话 idle
        // （无排队输入、无弹窗、无流式）。idle 时整轮已完整落盘，全量复制不会产生孤儿 tool_use，
        // 因此不限制该轮是否有工具调用。分支始终复制全量历史，按钮位置只是入口。
        const branchMessageIds = new Set<string>();
        const canBranchNow = processingState === 'idle'
            && pendingInputs.length === 0
            && !activeDialog
            && !streamingAssistantId;
        if (canBranchNow) {
            for (let gi = 0; gi < groups.length; gi++) {
                const group = groups[gi];
                if (group.items[0]?.type !== 'user') continue;
                // 中间轮次需要下一轮用户输入的 uuid 作为 core 截断锚点；
                // 旧历史恢复的消息无 uuid，无法截断，则该轮不显示按钮（最后一轮全量分支不受影响）
                const nextGroup = groups[gi + 1];
                if (nextGroup && !nextGroup.items[0]?.uuid) continue;
                for (let i = group.items.length - 1; i >= 0; i--) {
                    const m = group.items[i];
                    if (m.type === 'assistant' && m.content?.completed !== false
                        && !!(m.content?.content && m.content.content.trim())) {
                        branchMessageIds.add(m.id);
                        break;
                    }
                }
            }
        }

        // 非最后一轮后面已有下一轮的用户输入，轮末的终端命令数量不会再变，可以折叠成组
        // data-turn：左缘轮次指示条按它定位与计算当前轮（以用户输入开头的轮次才编号，与 turnNavItems 的条目一一对应）
        let navIdx = -1;
        return groups.map((group, gi) => (
            <div key={group.key} className="turn-group" data-turn={group.items[0]?.type === 'user' ? ++navIdx : undefined}>
                {groupMessages(group.items, {
                    streamingToolId,
                    showThinkingText: shouldShowThinkingText,
                    tailClosed: gi < groups.length - 1,
                    // 非最后一轮的文件编辑并入混合工具组（组头计「编辑 n 个文件」）；最后一轮保持逐条，改了什么文件一眼可见
                    groupEdits: gi < groups.length - 1,
                }).map((item) => {
                    if (item.kind === 'group') {
                        return (
                            <div key={item.id} className="msg-wrap">
                                <GroupedToolBlock
                                    messages={item.messages}
                                    vscode={vscode}
                                />
                            </div>
                        );
                    }
                    if (item.kind === 'genImage') {
                        return (
                            <div key={item.id} className="msg-wrap">
                                <GeneratedImageBlock contents={item.messages.map(m => m.content)} vscode={vscode} />
                            </div>
                        );
                    }
                    if (item.kind === 'mcpRun') {
                        return (
                            <div key={item.id} className="msg-wrap">
                                <McpRunBlock server={item.server} messages={item.messages} />
                            </div>
                        );
                    }

                    const message = group.items[item.originalIndex];

                    // 思考阶段（无正文、未进入流式、且思考文本不展示）的 assistant 消息会渲染为空，
                    // 不输出空的 .msg-wrap，避免其 content-visibility 占位高度把下方 Spinner 顶下去再回弹。
                    if (message.type === 'assistant') {
                        const hasReasoning = shouldShowThinkingText && !!(message.reasoning && message.reasoning.trim());
                        const isStreaming = streamingAssistantId === message.id;
                        const hasContent = isStreaming || !!(message.content?.content && message.content.content.trim());
                        if (!hasReasoning && !hasContent) return null;
                    }

                    // 目标自动续轮只有「目标第 n/m 轮」标签行，不吸顶；运行中轮内注入的气泡在组内不是开头，也不吸顶（本轮开头的输入继续吸顶）；用户 / 定时任务输入照常吸顶
                    return (
                        <div
                            key={message.id}
                            className={`msg-wrap${message.type === 'user' && !isGoalRound(message) && !message.injected ? ' msg-wrap--sticky-user' : ''}`}
                        >
                            <MessageItem
                                message={message}
                                vscode={vscode}
                                streamingAssistantId={streamingAssistantId}
                                streamingToolId={streamingToolId}
                                showThinkingText={shouldShowThinkingText}
                                processingState={processingState}
                                onFork={handleFork}
                                isLastMessage={message.id === lastMessageId}
                                inLastTurn={gi === groups.length - 1}
                                canBranch={branchMessageIds.has(message.id)}
                                onBranch={handleBranch}
                            />
                        </div>
                    );
                })}
                {(gi < groups.length - 1 || processingState === 'idle') && renderVizEmbeds(vizPathsOf(group.items))}
            </div>
        ));
    }, [visibleMessages, modelName, availableModels, activeDialog, processingState, streamingAssistantId, streamingToolId, agentMode, thinkingEnabled, showThinkingText, handleFork, handleBranch, pendingInputs]);

    // 左缘轮次指示条的条目：输入轮数够多时才显示（预览模式的假消息不算）
    const navItems = useMemo(
        () => (visibleMessages.length ? turnNavItems(visibleMessages, processingState === 'processing') : []),
        [visibleMessages, processingState],
    );
    const runningTasksList = useMemo(() => Array.from(runningTasks.values()), [runningTasks]);
    // 输入框上方其他状态条的数量：新条出现时用于收起待办 / 文件变更面板
    const statusBarCount =
        (goal && goal.status !== 'completed' ? 1 : 0) +
        (runningTasksList.length > 0 ? 1 : 0) +
        (showHandoffBanner ? 1 : 0);

    return (
        <SessionContext.Provider value={sessionId}>
            <SessionActiveContext.Provider value={active}>
            <AgentDialogContext.Provider value={agentDialogSignal}>
            <div className="chat-session" style={{ display: active ? 'flex' : 'none' }}>
                <div className="output-scroll-wrap">
                <div id="output-container" ref={outputContainerRef} className={[stick && 'stick-bottom', overflow && !stick && 'fade-bottom'].filter(Boolean).join(' ') || undefined}>
                <div className="output-content" ref={outputContentRef}>
                    {renderedContent}
                    {progressMessage && (
                        <div className="output-line ai-response-block" id="progress-message">
                            {progressMessage}
                        </div>
                    )}
                    {isSpinnerVisible && (
                        <ProcessingSpinner
                            accumulatedSeconds={spinnerAccumulatedSeconds}
                            in_progress={todos.find(t => t.status === 'in_progress')?.progressText || ''}
                            next_progress={todos.find(t => t.status === 'pending')?.title || ''}
                        />
                    )}
                    {pendingInputs.map(p => (
                        <UserInputBlock
                            key={p.inputId}
                            pending
                            content={p.content}
                            attachments={p.attachments}
                            pastes={p.pastes}
                            source={p.source}
                            goal={p.goal}
                            vscode={vscode}
                        />
                    ))}
                    {activeDialog?.type === 'quickchat' && (
                        <QuickChatDialog
                            data={activeDialog.data}
                            onClose={() => setDialogQueue(prev => prev.slice(1))}
                        />
                    )}
                    {goalEditing && goal && (
                        <GoalEditDialog
                            goal={goal}
                            onSave={(text) => {
                                vscode.postMessage({ type: 'updateGoal', text });
                                setGoalEditing(false);
                            }}
                            onCancel={() => setGoalEditing(false)}
                        />
                    )}
                    {forkDialog && (
                        <ForkDialog
                            preview={forkDialog.preview}
                            onConfirm={(restoreFiles) => {
                                vscode.postMessage({
                                    type: 'forkSession',
                                    sessionId,
                                    uuid: forkDialog.uuid,
                                    restoreFiles,
                                    reqId: `forkrun-${Date.now()}`
                                });
                            }}
                            onCancel={() => setForkDialog(null)}
                        />
                    )}
                    {activeDialog?.type === 'permission' && (
                        <PermissionDialog
                            permissionData={activeDialog.data}
                            onPermissionSelect={handleBashPermission}
                            onCancel={handleStop}
                            vscode={vscode}
                        />
                    )}
                    {activeDialog?.type === 'askForm' && (
                        <AskFormDialog
                            data={activeDialog.data}
                            onSubmit={handleAskFormSubmit}
                            onSkip={handleAskFormSkip}
                            onCancel={handleStop}
                        />
                    )}
                    {activeDialog?.type === 'planExit' && (
                        <PlanExitDialog
                            data={activeDialog.data}
                            onSubmit={handlePlanExitSubmit}
                            onCancel={handleStop}
                            vscode={vscode}
                        />
                    )}
                    {showModelReminder && (
                        <ModelConfigReminder
                            visible
                            onClose={handleCloseModelConfigReminder}
                            onOpenConfig={handleOpenConfig}
                            onLanguageChange={handleLanguageChange}
                        />
                    )}
                    {PREVIEW_MODE && <PreviewDialogs vscode={vscode} />}
                </div>
                </div>
                {/* 左缘轮次指示条：悬停单条短横线弹出该轮小面板，点击跳到该轮用户输入 */}
                {navItems.length >= MIN_TURNS && <TurnNav containerRef={outputContainerRef} items={navItems} />}
                {/* 回到底部：内容超出一屏且离底时悬浮显示；运行中换成三点动画表示仍在生成 */}
                {overflow && !stick && (
                    <button
                        className="scroll-bottom-btn"
                        title={t('chat.scrollBottom')}
                        onClick={handleScrollBottomClick}
                    >
                        {processingState === 'processing' ? (
                            <span className="run-dots"><i /><i /><i /></span>
                        ) : (
                            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M8 3v10M3.5 8.5L8 13l4.5-4.5" />
                            </svg>
                        )}
                    </button>
                )}
                </div>
                <TodosPanel todos={todos} onScrollToBottom={scrollToBottom} statusBarCount={statusBarCount} />
                <FileChangesPanel
                    changes={fileChanges}
                    vscode={vscode}
                    onScrollToBottom={scrollToBottom}
                    statusBarCount={statusBarCount}
                />
                {/* 长期目标状态条：紧贴输入框上方（文件面板之下）；有目标即显示（含暂停 / 受阻，便于恢复或清除），完成后不再展示，记录留在轮末达成块 */}
                {goal && goal.status !== 'completed' && (
                    <GoalBar
                        goal={goal}
                        onAction={(action: GoalBarAction) => vscode.postMessage({ type: 'goalAction', action })}
                        onEdit={() => setGoalEditing(true)}
                    />
                )}
                {/* 后台任务状态条：与长期目标条同层紧贴输入框上方，点击打开后台任务管理页 */}
                {runningTasksList.length > 0 && (
                    <BgTasksBar
                        tasks={runningTasksList}
                        onOpen={(taskId) => vscode.postMessage({ type: 'openConfig', page: 'task', taskId })}
                        onStop={(taskId) => vscode.postMessage({ type: 'stopBgTask', taskId })}
                        onStopAll={() => vscode.postMessage({ type: 'stopAllBgTasks' })}
                    />
                )}
                {/* 上下文超过 50% 一次性建议条：本轮正常产出结论进入空闲后展示 */}
                {showHandoffBanner && (
                    <ContextHandoffBanner
                        tokenInfo={tokenInfo}
                        onHandoff={() => {
                            setShowHandoffBanner(false);
                            handleSend(`/${HANDOFF_COMMAND}`, [], [], []);
                        }}
                        onNewSession={() => {
                            setShowHandoffBanner(false);
                            vscode.postMessage({ type: 'createSession', mode: agentMode });
                        }}
                        onCompact={() => {
                            setShowHandoffBanner(false);
                            handleSend('/compact', [], [], []);
                        }}
                        onDismiss={() => setShowHandoffBanner(false)}
                    />
                )}
                <InputBox
                    ref={inputBoxRef}
                    vscode={vscode}
                    disabled={inputDisabled}
                    placeholder={inputPlaceholder}
                    isGenerating={processingState === 'processing'}
                    showBashPermission={!!activeDialog}
                    onSend={handleSend}
                    onStop={handleStop}
                    tokenInfo={tokenInfo}
                    modelName={modelName}
                    availableModels={availableModels}
                    agentMode={agentMode}
                    agentModeLocked={agentModeLocked}
                    onAgentModeChange={handleAgentModeChange}
                    permissionLevel={permissionLevel}
                    onPermissionLevelChange={handlePermissionLevelChange}
                    prediction={inputPrediction}
                    voiceSupported={voiceSupported}
                />
            </div>
            </AgentDialogContext.Provider>
            </SessionActiveContext.Provider>
        </SessionContext.Provider>
    );
};

/**
 * 顶层应用：管理多会话 tab 与会话集合。
 * 每个会话渲染一个常驻挂载的 ChatSession，非 active 时隐藏。
 */
const App: React.FC<AppProps> = ({ vscode }) => {
    const t = useT();
    // 语音输入仅 macOS VSCode 本地宿主支持：JB 与非 macOS 客户端直接不展示相关 UI
    const IS_MAC_CLIENT = /Mac/i.test(navigator.platform || '');
    const [sessions, setSessions] = useState<SessionMeta[]>([]);
    const [activeId, setActiveId] = useState<string | null>(null);
    const [voiceSupported, setVoiceSupported] = useState<boolean>(false);
    const [errorBanner, setErrorBanner] = useState<string>('');
    const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const showError = useCallback((msg: string) => {
        setErrorBanner(msg);
        if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
        errorTimerRef.current = setTimeout(() => setErrorBanner(''), 4000);
    }, []);

    useEffect(() => {
        const handleMessage = (event: MessageEvent) => {
            const message = event.data;
            switch (message.type) {
                // 宿主下发的路径展示环境（home / 项目根 / 平台），工具行与权限卡据此缩写 ~、判定项目外
                case 'envInfo':
                    setPathEnv(message);
                    setVoiceSupported(IS_MAC_CLIENT && !!message.voiceSupported);
                    break;
                case 'sessionOpened':
                    setSessions(prev => {
                        if (prev.some(s => s.id === message.sessionId)) {
                            return prev.map(s => s.id === message.sessionId
                                ? { ...s, title: message.title || s.title }
                                : s);
                        }
                        return [...prev, { id: message.sessionId, title: message.title || t('common.newSession'), processing: false, waiting: false, isClaw: !!message.isClaw }];
                    });
                    setActiveId(message.sessionId);
                    break;
                case 'sessionClosed':
                    streamingStore.clear(message.sessionId);
                    setSessions(prev => prev.filter(s => s.id !== message.sessionId));
                    setActiveId(prev => (prev === message.sessionId ? (message.nextActiveId ?? null) : prev));
                    break;
                case 'sessionCreateFailed':
                    showError(message.error || t('chat.createSessionFailed'));
                    break;
                case 'sessionTitleUpdate':
                    setSessions(prev => prev.map(s => s.id === message.sessionId
                        ? { ...s, title: message.title || s.title }
                        : s));
                    break;
                case 'switchToSession':
                    setActiveId(message.sessionId);
                    break;
                case 'stateUpdate':
                    if (message.sessionId) {
                        setSessions(prev => prev.map(s => s.id === message.sessionId
                            ? { ...s, processing: message.state === 'processing' }
                            : s));
                    }
                    break;
                // 路径校验与图片解析的回包在顶层统一处理：临时标识全局唯一，直接按标识找元素，
                // 不必让每条回复块各挂一个窗口监听（长会话里监听器数量与消息数成正比）。
                case 'filePathVerified': {
                    const el = document.querySelector<HTMLElement>(`[data-temp-id="${message.tempId}"]`);
                    if (el) {
                        if (message.exists) {
                            el.classList.add('file-path-code');
                            el.setAttribute('data-file-path', message.filePath);
                            if (message.lineInfo) el.setAttribute('data-line-info', message.lineInfo);
                        }
                        // 不存在时保持普通行内代码外观。
                        el.removeAttribute('data-temp-id');
                    }
                    break;
                }
                case 'imagePathResolved': {
                    const el = document.querySelector<HTMLImageElement>(`img[data-img-temp-id="${message.tempId}"]`);
                    if (el) {
                        if (message.exists && message.src) {
                            el.setAttribute('src', message.src);
                            el.removeAttribute('data-img-temp-id');
                        } else {
                            // 本地图片不存在：退回展示原始 markdown 文本（保留 alt 与路径信息）
                            const fallback = document.createElement('span');
                            fallback.style.display = 'block';
                            fallback.textContent = el.getAttribute('data-md-original') || '';
                            el.parentNode?.replaceChild(fallback, el);
                        }
                    }
                    break;
                }
            }
        };

        window.addEventListener('message', handleMessage);
        vscode.postMessage({ type: 'frontendReady' });

        return () => {
            window.removeEventListener('message', handleMessage);
            if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
        };
    }, []);

    const handleSwitch = (id: string) => {
        setActiveId(id);
        vscode.postMessage({ type: 'switchSession', sessionId: id });
    };

    const handleClose = (id: string) => {
        vscode.postMessage({ type: 'closeSession', sessionId: id });
    };

    const handleWaitingChange = useCallback((id: string, waiting: boolean) => {
        setSessions(prev => prev.map(s =>
            s.id === id && s.waiting !== waiting ? { ...s, waiting } : s
        ));
    }, []);

    return (
        <>
            <SessionTabs
                sessions={sessions}
                activeId={activeId}
                onSwitch={handleSwitch}
                onClose={handleClose}
            />
            {errorBanner && (
                <div className="session-error-banner" onClick={() => setErrorBanner('')}>
                    {errorBanner}
                </div>
            )}
            <div className="sessions-host">
                {sessions.map(s => (
                    <ChatSession
                        key={s.id}
                        vscode={vscode}
                        sessionId={s.id}
                        active={s.id === activeId}
                        isClaw={s.isClaw}
                        voiceSupported={voiceSupported}
                        onWaitingChange={handleWaitingChange}
                    />
                ))}
            </div>
        </>
    );
};

export default App;
