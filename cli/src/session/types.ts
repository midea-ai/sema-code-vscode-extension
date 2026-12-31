/**
 * Session & Feed domain types (living types, no direct `sema-core` imports).
 */

import type { MediaAttachmentSummary } from '../input/mediaAttachments.js';
import type { PasteRef } from '../input/pasteAttachments.js';
import type { SupportedImageMediaType } from '../platform/clipboard.js';

export interface ImageAttachmentInput {
  readonly type: 'image';
  readonly data: string;
  readonly media_type: SupportedImageMediaType;
  readonly path?: string;
}

export type AgentMode = 'Agent' | 'Plan' | 'Design';
export type PermissionLevel = 'Ask' | 'AutoEdit' | 'AutoRun' | 'Bypass';
export type SessionState = 'idle' | 'processing';
export type InputSource = 'user' | 'cron' | 'goal';

export type GoalStatus = 'running' | 'paused' | 'completed' | 'blocked';

export interface GoalState {
  readonly text: string;
  readonly status: GoalStatus;
  readonly round: number;
  readonly maxRounds: number;
  readonly idleRounds: number;
  readonly summary?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface GoalInputMark {
  readonly action: 'set' | 'update' | 'round';
  readonly round: number;
  readonly maxRounds: number;
}

export type GoalUpdateReason =
  | 'set'
  | 'updated'
  | 'round'
  | 'completed'
  | 'blocked'
  | 'cleared'
  | 'resumed'
  | 'paused'
  | 'error'
  | 'noProgress'
  | 'maxRounds'
  | 'mode'
  | 'status';

export interface QuickChatEntry {
  readonly id: string;
  readonly question: string;
  readonly content: string;
  readonly timestamp: number;
}

export type ToolStatus =
  | 'running'
  | 'completed'
  | 'error'
  | 'interrupted'
  | 'denied';

export interface AgentToolMeta {
  readonly taskId: string;
  readonly agentType: string;
  readonly title: string;
  readonly instructions?: string;
  readonly background?: boolean;
  readonly stepCount: number;
  readonly lastAction?: string;
  readonly resultText?: string;
  readonly trace?: readonly string[];
}

export type BackgroundTaskType = 'RunShell' | 'SubAgent' | 'MCPTool';
export type BackgroundTaskStatus = 'running' | 'completed' | 'failed' | 'killed';

export interface BackgroundTaskItem {
  readonly taskId: string;
  readonly pid?: number;
  readonly type: BackgroundTaskType;
  readonly status: BackgroundTaskStatus;
  readonly command: string;
  readonly filepath?: string;
  readonly agentType?: string;
  readonly progress?: string;
  readonly foreground?: boolean;
  readonly startTime: number;
  readonly endTime?: number;
  readonly summary?: string;
}

export type FileChangeState =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'unchanged'
  | 'unknown';

export type FileChangeStatus =
  | 'ok'
  | 'binary'
  | 'tooLarge'
  | 'baselineUnavailable'
  | 'currentUnreadable';

export interface FileChangeHunk {
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly lines: readonly string[];
}

export interface FileChangeSummary {
  readonly filePath: string;
  readonly displayPath: string;
  readonly state: FileChangeState;
  readonly status: FileChangeStatus;
  readonly baselineExists: boolean;
  readonly additions?: number;
  readonly removals?: number;
  readonly line?: number;
  readonly rawChanged?: boolean;
}

export interface FileDiffData extends FileChangeSummary {
  readonly currentExists: boolean;
  readonly baselineText?: string;
  readonly currentText?: string;
  readonly hunks?: readonly FileChangeHunk[];
}

export interface RevertFileItemResult {
  readonly filePath: string;
  readonly displayPath: string;
  readonly action: 'restored' | 'deleted' | 'failed';
  readonly error?: string;
}

export type ForkFileEffect = 'modify' | 'recreate' | 'delete';

export interface ForkFileChangeItem {
  readonly filePath: string;
  readonly displayPath: string;
  readonly effect: ForkFileEffect;
  readonly additions: number;
  readonly removals: number;
  readonly binary?: boolean;
}

export interface ForkPreviewData {
  readonly messageUuid: string;
  readonly canRestoreFiles: boolean;
  readonly files: readonly ForkFileChangeItem[];
}

export interface ForkExecOptions {
  readonly restoreFiles?: boolean;
}

export type ForkExecResult =
  | {
      readonly ok: true;
      readonly sessionId: string;
      readonly restoredFiles: readonly string[];
    }
  | { readonly ok: false; readonly error: string };

export type BranchExecResult =
  | { readonly ok: true; readonly sessionId: string }
  | { readonly ok: false; readonly error: string };

export interface ToolBlock {
  readonly id: string;
  readonly toolId?: string;
  readonly toolName: string;
  readonly title: string;
  readonly summary?: string;
  readonly content: string | Record<string, unknown>;
  readonly status: ToolStatus;
  readonly autoApproved?: boolean;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly agentMeta?: AgentToolMeta;
}

export interface ToolPermissionRequest {
  readonly agentId: string;
  readonly toolId: string;
  readonly toolName: string;
  readonly title: string;
  readonly content: string | Record<string, unknown>;
  readonly options: Readonly<Record<string, string>>;
}

export type TodoTaskStatus = 'pending' | 'in_progress' | 'completed';

export interface TodoItem {
  readonly id: string;
  readonly title: string;
  readonly status: TodoTaskStatus;
  readonly progressText: string;
}

export type PickOptionQuestion =
  | {
      readonly type: 'radio';
      readonly id: string;
      readonly label: string;
      readonly required?: boolean;
      readonly options: readonly string[];
    }
  | {
      readonly type: 'checkbox';
      readonly id: string;
      readonly label: string;
      readonly required?: boolean;
      readonly options: readonly string[];
      readonly maxSelections?: number;
    }
  | {
      readonly type: 'select';
      readonly id: string;
      readonly label: string;
      readonly required?: boolean;
      readonly options: readonly string[];
    }
  | {
      readonly type: 'text';
      readonly id: string;
      readonly label: string;
      readonly required?: boolean;
      readonly placeholder?: string;
    }
  | {
      readonly type: 'textarea';
      readonly id: string;
      readonly label: string;
      readonly required?: boolean;
      readonly placeholder?: string;
    };

export interface PickOptionRequest {
  readonly agentId: string;
  readonly questions: readonly PickOptionQuestion[];
  readonly estimatedTime?: string;
  readonly intro?: string;
}

export type PlanExitOption = 'startEditing' | 'clearContextAndStart';

export interface PlanExitRequest {
  readonly agentId: string;
  readonly planFilePath: string;
  readonly planContent: string;
  readonly options: {
    readonly startEditing: string;
    readonly clearContextAndStart: string;
  };
}

export interface FileReferenceItem {
  readonly type: 'file' | 'dir';
  readonly name: string;
  readonly content: string;
}

export interface SessionUsage {
  readonly useTokens: number;
  readonly maxTokens: number;
  readonly promptTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
}

export interface UserMessageBlock {
  readonly kind: 'user';
  readonly id: string;
  readonly uuid?: string;
  readonly text: string;
  readonly attachments?: readonly MediaAttachmentSummary[];
  readonly pastes?: readonly PasteRef[];
  readonly injected?: boolean;
  readonly source?: InputSource;
  readonly goal?: GoalInputMark;
  readonly timestamp: number;
}

export interface AssistantMessageBlock {
  readonly kind: 'assistant';
  readonly id: string;
  readonly text: string;
  readonly reasoning?: string;
  readonly streaming: boolean;
  readonly timestamp: number;
}

export interface ToolFeedBlock {
  readonly kind: 'tool';
  readonly id: string;
  readonly tool: ToolBlock;
}

export type SystemNoticeLevel = 'muted' | 'info' | 'warning' | 'error';

export interface SystemNoticeBlock {
  readonly kind: 'system';
  readonly id: string;
  readonly level: SystemNoticeLevel;
  readonly title?: string;
  readonly text: string;
  readonly supplementary?: boolean;
  readonly timestamp: number;
}

export interface FileReferenceFeedBlock {
  readonly kind: 'file_reference';
  readonly id: string;
  readonly references: readonly FileReferenceItem[];
  readonly timestamp: number;
}

export interface GoalAchievedFeedBlock {
  readonly kind: 'goal_achieved';
  readonly id: string;
  readonly summary: string;
  readonly timestamp: number;
}

export type FeedBlock =
  | UserMessageBlock
  | AssistantMessageBlock
  | ToolFeedBlock
  | SystemNoticeBlock
  | FileReferenceFeedBlock
  | GoalAchievedFeedBlock;

export interface PendingPermission {
  readonly kind: 'tool_permission';
  readonly id: string;
  readonly request: ToolPermissionRequest;
}

export interface PendingPickOption {
  readonly kind: 'pick_option';
  readonly id: string;
  readonly request: PickOptionRequest;
}

export interface PendingPlanExit {
  readonly kind: 'plan_exit';
  readonly id: string;
  readonly request: PlanExitRequest;
}

export type PendingInteraction =
  | PendingPermission
  | PendingPickOption
  | PendingPlanExit;

export interface RetractedDraft {
  readonly seq: number;
  readonly text: string;
  readonly pastes?: readonly PasteRef[];
}

export interface SessionSnapshot {
  readonly sessionId: string;
  readonly workingDir: string;
  readonly ready: boolean;
  readonly state: SessionState;
  readonly model: string;
  readonly availableModels: readonly string[];
  readonly agentMode: AgentMode;
  readonly permissionLevel: PermissionLevel;
  readonly committedBlocks: readonly FeedBlock[];
  readonly liveBlocks: readonly FeedBlock[];
  readonly pendingInteraction: PendingInteraction | null;
  readonly pendingQueue: readonly PendingInteraction[];
  readonly usage: SessionUsage | null;
  readonly todos: readonly TodoItem[];
  readonly backgroundTasks: readonly BackgroundTaskItem[];
  readonly goal: GoalState | null;
  readonly quickChat: QuickChatEntry | null;
  readonly topic: string;
  readonly turnCount: number;
  readonly lastError: string | null;
  /** Internal map of toolIds marked auto-approved via `tool:permission:auto`. */
  readonly autoApprovedToolIds: readonly string[];
  /** Project-level input history delivered by `session:ready`. */
  readonly projectInputHistory: readonly string[];
  /** Next-input prediction ghost text delivered by `input:predict`. */
  readonly inputPrediction: string;
  /** Latest retracted input draft to restore into the input box. */
  readonly retractedDraft: RetractedDraft | null;
}

export type SessionEvent =
  | {
      readonly type: 'session:ready';
      readonly timestamp?: number;
      readonly data: {
        readonly sessionId: string;
        readonly workingDir: string;
        readonly usage?: SessionUsage;
        readonly projectInputHistory?: readonly string[];
        readonly todos?: readonly TodoItem[];
        readonly goal?: GoalState | null;
      };
    }
  | {
      readonly type: 'state:update';
      readonly timestamp?: number;
      readonly data: { readonly state: SessionState };
    }
  | {
      readonly type: 'input:processing';
      readonly timestamp?: number;
      readonly data: {
        readonly inputId: string;
        readonly input: string;
        readonly originalInput?: string;
        readonly attachments?: readonly MediaAttachmentSummary[];
        readonly injected?: boolean;
        readonly source?: InputSource;
        readonly goal?: GoalInputMark;
      };
    }
  | {
      readonly type: 'input:retracted';
      readonly timestamp?: number;
      readonly data: {
        readonly inputId: string;
        readonly input: string;
        readonly originalInput?: string;
      };
    }
  | {
      readonly type: 'input:predict';
      readonly timestamp?: number;
      readonly data: {
        readonly prediction: string;
      };
    }
  | {
      readonly type: 'message:thinking:chunk';
      readonly timestamp?: number;
      readonly data: { readonly id: string; readonly delta: string };
    }
  | {
      readonly type: 'message:text:chunk';
      readonly timestamp?: number;
      readonly data: { readonly id: string; readonly delta: string };
    }
  | {
      readonly type: 'message:complete';
      readonly timestamp?: number;
      readonly data: {
        readonly id: string;
        readonly agentId?: string;
        readonly reasoning: string;
        readonly content: string;
        readonly hasToolCalls: boolean;
      };
    }
  | {
      readonly type: 'tool:permission:request';
      readonly timestamp?: number;
      readonly data: ToolPermissionRequest;
    }
  | {
      readonly type: 'tool:permission:auto';
      readonly timestamp?: number;
      readonly data: {
        readonly agentId?: string;
        readonly toolId: string;
        readonly toolName: string;
        readonly content?: string;
      };
    }
  | {
      readonly type: 'tool:execution:chunk';
      readonly timestamp?: number;
      readonly data: {
        readonly agentId?: string;
        readonly toolId: string;
        readonly toolName: string;
        readonly title: string;
        readonly summary?: string;
        readonly content: string | Record<string, unknown>;
        readonly interrupted?: boolean;
      };
    }
  | {
      readonly type: 'tool:execution:complete';
      readonly timestamp?: number;
      readonly data: {
        readonly agentId?: string;
        readonly toolId: string;
        readonly toolName: string;
        readonly title: string;
        readonly summary?: string;
        readonly content: string | Record<string, unknown>;
        readonly interrupted?: boolean;
      };
    }
  | {
      readonly type: 'tool:execution:error';
      readonly timestamp?: number;
      readonly data: {
        readonly agentId?: string;
        readonly toolId?: string;
        readonly toolName: string;
        readonly title: string;
        readonly content: string;
      };
    }
  | {
      readonly type: 'task:agent:start';
      readonly timestamp?: number;
      readonly data: {
        readonly taskId: string;
        readonly agent_type: string;
        readonly title: string;
        readonly instructions?: string;
        readonly background?: boolean;
      };
    }
  | {
      readonly type: 'task:agent:end';
      readonly timestamp?: number;
      readonly data: {
        readonly taskId: string;
        readonly status: 'completed' | 'failed' | 'interrupted';
        readonly content: string;
      };
    }
  | {
      readonly type: 'task:start';
      readonly timestamp?: number;
      readonly data: {
        readonly taskId: string;
        readonly pid?: number;
        readonly command: string;
        readonly filepath?: string;
        readonly status: BackgroundTaskStatus;
        readonly type: BackgroundTaskType;
        readonly agentType?: string;
        readonly progress?: string;
      };
    }
  | {
      readonly type: 'task:end';
      readonly timestamp?: number;
      readonly data: {
        readonly taskId: string;
        readonly status: 'completed' | 'failed' | 'killed';
        readonly summary: string;
      };
    }
  | {
      readonly type: 'task:progress';
      readonly timestamp?: number;
      readonly data: {
        readonly taskId: string;
        readonly progress: string;
        readonly current?: number;
        readonly total?: number;
      };
    }
  | {
      readonly type: 'task:transfer';
      readonly timestamp?: number;
      readonly data: {
        readonly taskId: string;
        readonly pid?: number;
        readonly command?: string;
        readonly filepath?: string;
        readonly status?: BackgroundTaskStatus;
        readonly type?: BackgroundTaskType;
        readonly agentType?: string;
        readonly progress?: string;
      };
    }
  | {
      readonly type: 'session:interrupted';
      readonly timestamp?: number;
      readonly data: { readonly agentId?: string; readonly content: string };
    }
  | {
      readonly type: 'session:error';
      readonly timestamp?: number;
      readonly data: {
        readonly type: string;
        readonly error: { readonly code?: string; readonly message: string };
      };
    }
  | {
      readonly type: 'session:cleared';
      readonly timestamp?: number;
      readonly data: { readonly sessionId?: string | null };
    }
  | {
      readonly type: 'permissionLevel:update';
      readonly timestamp?: number;
      readonly data: { readonly level: PermissionLevel };
    }
  | {
      readonly type: 'model:update';
      readonly timestamp?: number;
      readonly data: {
        readonly modelName: string;
        readonly modelList: readonly string[];
      };
    }
  | {
      readonly type: 'conversation:usage';
      readonly timestamp?: number;
      readonly data: { readonly usage: SessionUsage };
    }
  | {
      readonly type: 'todos:update';
      readonly timestamp?: number;
      readonly data: readonly TodoItem[];
    }
  | {
      readonly type: 'topic:update';
      readonly timestamp?: number;
      readonly data: {
        readonly isNewTopic: boolean;
        readonly title: string;
      };
    }
  | {
      readonly type: 'file:reference';
      readonly timestamp?: number;
      readonly data: {
        readonly references: readonly FileReferenceItem[];
      };
    }
  | {
      readonly type: 'compact:exec';
      readonly timestamp?: number;
      readonly data: {
        readonly errMsg?: string;
        readonly mode?: 'summary' | 'truncated' | 'failed';
        readonly reason?: string;
        readonly tokenBefore: number;
        readonly tokenCompact: number;
        readonly compactRate: number;
      };
    }
  | {
      readonly type: 'compact:micro';
      readonly timestamp?: number;
      readonly data: {
        readonly clearedCount: number;
        readonly estimatedSavedTokens: number;
        readonly estimatedTokenAfter: number;
        readonly skippedFullCompact: boolean;
      };
    }
  | {
      readonly type: 'pick:option:request';
      readonly timestamp?: number;
      readonly data: PickOptionRequest;
    }
  | {
      readonly type: 'local:pick_option:resolved';
      readonly timestamp?: number;
      readonly data: {
        readonly interactionId?: string;
        readonly agentId: string;
        readonly answers: string | null;
      };
    }
  | {
      readonly type: 'plan:exit:request';
      readonly timestamp?: number;
      readonly data: PlanExitRequest;
    }
  | {
      readonly type: 'local:plan_exit:resolved';
      readonly timestamp?: number;
      readonly data: {
        readonly interactionId?: string;
        readonly agentId: string;
        readonly selected: PlanExitOption;
        readonly label?: string;
      };
    }
  | {
      readonly type: 'plan:implement';
      readonly timestamp?: number;
      readonly data: {
        readonly planFilePath: string;
        readonly planContent: string;
      };
    }
  | {
      readonly type: 'hook:notice';
      readonly timestamp?: number;
      readonly data: {
        readonly kind: 'systemMessage' | 'warning' | 'blocked';
        readonly hookEvent?: string;
        readonly message: string;
      };
    }
  | {
      readonly type: 'local:permission:resolved';
      readonly timestamp?: number;
      readonly data: {
        readonly toolId: string;
        readonly toolName: string;
        readonly title: string;
        readonly selected: string;
        readonly denied: boolean;
      };
    }
  | {
      readonly type: 'local:mode:update';
      readonly timestamp?: number;
      readonly data: { readonly mode: AgentMode };
    }
  | {
      readonly type: 'local:session:truncated';
      readonly timestamp?: number;
      readonly data: {
        readonly messageUuid: string;
      };
    }
  | {
      readonly type: 'goal:update';
      readonly timestamp?: number;
      readonly data: {
        readonly goal: GoalState | null;
        readonly reason?: GoalUpdateReason;
      };
    }
  | {
      readonly type: 'quickchat:response';
      readonly timestamp?: number;
      readonly data: {
        readonly question: string;
        readonly content: string;
      };
    }
  | {
      readonly type: 'local:quickchat:dismiss';
      readonly timestamp?: number;
      readonly data?: Record<string, never>;
    }
  | {
      readonly type: 'local:system:notice';
      readonly timestamp?: number;
      readonly data: {
        readonly level: SystemNoticeLevel;
        readonly title?: string;
        readonly text: string;
      };
    };

export interface HandoffReadyData {
  readonly prompt: string;
  readonly docPath?: string;
  readonly agentMode: AgentMode;
  readonly permissionLevel: PermissionLevel;
  readonly model: string;
}

export type SessionSnapshotListener = (snapshot: SessionSnapshot) => void;

export interface SessionController {
  getSnapshot(): SessionSnapshot;
  subscribe(listener: SessionSnapshotListener): () => void;
  sendInput(
    input: string,
    originalInput?: string,
    attachments?: readonly ImageAttachmentInput[],
  ): void;
  interrupt(): void;
  clearSession(): void;
  respondPermission(toolId: string, toolName: string, selected: string): boolean;
  respondPickOption(
    agentId: string,
    answers: string | null,
    interactionId?: string,
  ): boolean;
  respondPlanExit(
    agentId: string,
    selected: PlanExitOption,
    interactionId?: string,
  ): boolean;
  setMode(mode: AgentMode): void;
  setPermissionLevel(level: PermissionLevel): void;
  switchModel(modelName: string): Promise<void>;
  syncModelState?(modelName: string, modelList: readonly string[]): void;
  appendSystemNotice(text: string, level?: SystemNoticeLevel, title?: string): void;
  getTaskList?(): readonly BackgroundTaskItem[];
  getTaskOutput?(taskId: string): string;
  watchTask?(taskId: string, onDelta: (delta: string) => void): () => void;
  stopTask?(taskId: string): boolean;
  stopAllTasks?(): number;
  transferAgentToBackground?(taskId: string): boolean;
  getFileChanges?(): Promise<readonly FileChangeSummary[]>;
  getFileDiff?(filePath: string): Promise<FileDiffData>;
  revertFileChanges?(
    filePaths?: readonly string[],
  ): Promise<readonly RevertFileItemResult[]>;
  getForkPreview?(messageUuid: string): ForkPreviewData;
  fork?(
    messageUuid: string,
    options?: ForkExecOptions,
  ): Promise<ForkExecResult>;
  branch?(beforeMessageUuid?: string): Promise<BranchExecResult>;
  getGoal?(): GoalState | null;
  updateGoal?(text: string): GoalState | null;
  pauseGoal?(): GoalState | null;
  resumeGoal?(): GoalState | null;
  clearGoal?(): void;
  dismissQuickChat?(): void;
  startHandoff?(focus: string, displayText: string, lang: 'zh' | 'en'): void;
  onHandoffReady?(listener: (data: HandoffReadyData) => void): () => void;
  dispose(): void;
}
