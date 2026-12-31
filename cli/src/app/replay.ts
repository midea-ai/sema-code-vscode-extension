import { readFileSync } from 'node:fs';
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
  PermissionLevel,
  PlanExitOption,
  RevertFileItemResult,
  SessionController,
  SessionEvent,
  SessionSnapshot,
  SessionSnapshotListener,
  SystemNoticeLevel,
} from '../session/types.js';

export interface ReplayStep {
  readonly delayMs?: number;
  readonly event: SessionEvent;
}

export function loadReplayFixture(filePath: string): ReplayStep[] {
  const raw = readFileSync(filePath, 'utf8');
  const steps: ReplayStep[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#')) {
      continue;
    }
    const parsed = JSON.parse(trimmed) as ReplayStep | SessionEvent;
    if ('event' in parsed && parsed.event) {
      steps.push({
        delayMs: typeof parsed.delayMs === 'number' ? parsed.delayMs : 120,
        event: parsed.event,
      });
    } else {
      steps.push({ delayMs: 120, event: parsed as SessionEvent });
    }
  }
  return steps;
}

/**
 * Offline replay SessionController for zero-token visual & interactive testing (`--replay`).
 * Pauses replay whenever a `tool:permission:request` arrives until the user responds via TUI.
 */
export class ReplaySessionController implements SessionController {
  private readonly store: SessionStore;
  private readonly steps: ReplayStep[];
  private readonly instant: boolean;
  private cursor = 0;
  private timer: NodeJS.Timeout | null = null;
  private waitingForInteraction = false;
  private readonly deniedToolIds = new Set<string>();
  private disposed = false;

  constructor(
    steps: ReplayStep[],
    opts: {
      sessionId?: string;
      workingDir: string;
      permissionLevel: PermissionLevel;
      agentMode: AgentMode;
      model?: string;
      hydratedSnapshot?: SessionSnapshot;
      instant?: boolean;
    },
  ) {
    this.steps = steps;
    this.instant = Boolean(opts.instant);
    this.store = new SessionStore({
      sessionId: opts.sessionId || 'replay-session',
      workingDir: opts.workingDir,
      model: opts.model || opts.hydratedSnapshot?.model || 'replay-mock-model',
      availableModels: [
        opts.model || opts.hydratedSnapshot?.model || 'replay-mock-model',
      ],
      agentMode: opts.agentMode,
      permissionLevel: opts.permissionLevel,
      ready: true,
      hydratedSnapshot: opts.hydratedSnapshot,
    });
  }

  public start(): void {
    this.scheduleNext();
  }

  public getSnapshot(): SessionSnapshot {
    return this.store.getSnapshot();
  }

  public subscribe(listener: SessionSnapshotListener): () => void {
    return this.store.subscribe(listener);
  }

  public sendInput(input: string, originalInput?: string): void {
    const trimmed = input.trim();
    if (trimmed.startsWith('/quickchat ')) {
      const question = trimmed.slice('/quickchat '.length).trim();
      if (question) {
        this.store.dispatch({
          type: 'quickchat:response',
          data: {
            question,
            content: `（--replay 离线模拟回答）收到快速提问：**${question}**\n\n公式示例：$E = mc^2$`,
          },
        });
        return;
      }
    }
    if (trimmed.startsWith('/goal ')) {
      const text = trimmed.slice('/goal '.length).trim();
      if (text) {
        const prev = this.store.getSnapshot().goal;
        const now = Date.now();
        const nextGoal: GoalState = prev
          ? { ...prev, text, status: 'running', updatedAt: now }
          : {
              text,
              status: 'running',
              round: 1,
              maxRounds: 20,
              idleRounds: 0,
              createdAt: now,
              updatedAt: now,
            };
        this.store.dispatch({
          type: 'goal:update',
          data: { goal: nextGoal, reason: prev ? 'updated' : 'set' },
        });
        return;
      }
    }
    this.store.dispatch({
      type: 'input:processing',
      data: {
        inputId: `replay-in-${Date.now()}`,
        input,
        originalInput: originalInput ?? input,
      },
    });
    this.store.dispatch({
      type: 'local:system:notice',
      data: {
        level: 'muted',
        text: '离线回放模式，不会请求真实模型',
      },
    });
  }

  public interrupt(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.waitingForInteraction = false;
    this.cursor = this.steps.length;
    this.store.dispatch({
      type: 'session:interrupted',
      data: { content: '回放已中断。' },
    });
  }

  public clearSession(): void {
    this.store.dispatch({ type: 'session:cleared', data: { sessionId: 'replay-session' } });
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
    if (denied) {
      this.deniedToolIds.add(toolId);
    }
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

    this.resumeIfQueueEmpty();
    return true;
  }

  public respondPickOption(
    agentId: string,
    answers: string | null,
    interactionId?: string,
  ): boolean {
    this.store.dispatch({
      type: 'local:pick_option:resolved',
      data: {
        interactionId,
        agentId,
        answers,
      },
    });
    this.resumeIfQueueEmpty();
    return true;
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
    this.resumeIfQueueEmpty();
    return true;
  }

  private resumeIfQueueEmpty(): void {
    if (
      this.waitingForInteraction &&
      this.store.getSnapshot().pendingQueue.length === 0
    ) {
      this.waitingForInteraction = false;
      this.scheduleNext();
    }
  }

  public setMode(mode: AgentMode): void {
    this.store.dispatch({ type: 'local:mode:update', data: { mode } });
  }

  public setPermissionLevel(level: PermissionLevel): void {
    this.store.dispatch({ type: 'permissionLevel:update', data: { level } });
  }

  public async switchModel(modelName: string): Promise<void> {
    this.store.dispatch({
      type: 'model:update',
      data: {
        modelName,
        modelList: this.store.getSnapshot().availableModels,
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
    return this.store.getSnapshot().backgroundTasks;
  }

  public getTaskOutput(taskId: string): string {
    const snap = this.store.getSnapshot();
    const task = snap.backgroundTasks.find((t) => t.taskId === taskId);
    if (task?.summary) return task.summary;
    const allBlocks = [...snap.committedBlocks, ...snap.liveBlocks];
    for (const b of allBlocks) {
      if (
        b.kind === 'tool' &&
        (b.tool.toolId === taskId || b.tool.agentMeta?.taskId === taskId)
      ) {
        if (b.tool.agentMeta?.resultText) return b.tool.agentMeta.resultText;
        if (typeof b.tool.content === 'string' && b.tool.content) {
          return b.tool.content;
        }
      }
    }
    return task?.progress ?? '';
  }

  public watchTask(): () => void {
    return () => {};
  }

  public stopTask(taskId: string): boolean {
    const exists = this.store
      .getSnapshot()
      .backgroundTasks.some((t) => t.taskId === taskId && t.status === 'running');
    if (!exists) return false;
    this.store.dispatch({
      type: 'task:end',
      data: {
        taskId,
        status: 'killed',
        summary: `Stopped task ${taskId} (replay)`,
      },
    });
    return true;
  }

  public stopAllTasks(): number {
    const running = this.store
      .getSnapshot()
      .backgroundTasks.filter((t) => t.status === 'running');
    for (const task of running) {
      this.stopTask(task.taskId);
    }
    return running.length;
  }

  public transferAgentToBackground(taskId: string): boolean {
    const liveAgent = this.store
      .getSnapshot()
      .liveBlocks.find(
        (b) =>
          b.kind === 'tool' &&
          b.tool.agentMeta?.taskId === taskId &&
          !b.tool.agentMeta.background,
      );
    if (!liveAgent || liveAgent.kind !== 'tool') return false;
    this.store.dispatch({
      type: 'task:transfer',
      data: {
        taskId,
        type: 'SubAgent',
        status: 'running',
        command: liveAgent.tool.title,
        agentType: liveAgent.tool.agentMeta?.agentType,
      },
    });
    return true;
  }

  public async getFileChanges(): Promise<readonly FileChangeSummary[]> {
    return [
      {
        filePath: '/workspace/sema-demo/src/auth/session.ts',
        displayPath: 'src/auth/session.ts',
        state: 'modified',
        status: 'ok',
        baselineExists: true,
        additions: 4,
        removals: 2,
        line: 41,
      },
      {
        filePath: '/workspace/sema-demo/src/auth/session.test.ts',
        displayPath: 'src/auth/session.test.ts',
        state: 'added',
        status: 'ok',
        baselineExists: false,
        additions: 7,
        removals: 0,
        line: 1,
      },
      {
        filePath: '/workspace/sema-demo/src/config/defaults.ts',
        displayPath: 'src/config/defaults.ts',
        state: 'modified',
        status: 'ok',
        baselineExists: true,
        additions: 1,
        removals: 1,
        line: 1,
      },
      {
        filePath: '/workspace/sema-demo/assets/robot.png',
        displayPath: 'assets/robot.png',
        state: 'added',
        status: 'binary',
        baselineExists: false,
      },
    ];
  }

  public async getFileDiff(filePath: string): Promise<FileDiffData> {
    if (filePath.endsWith('session.ts')) {
      return {
        filePath,
        displayPath: 'src/auth/session.ts',
        state: 'modified',
        status: 'ok',
        baselineExists: true,
        currentExists: true,
        additions: 4,
        removals: 2,
        hunks: [
          {
            oldStart: 41,
            oldLines: 5,
            newStart: 41,
            newLines: 7,
            lines: [
              '   async refreshToken() {',
              '-    const res = await this.client.refresh();',
              '-    this.token = res.token;',
              '+    clearTimeout(this.expireTimer);',
              '+    const res = await this.client.refresh();',
              '+    this.token = res.token;',
              '+    this.scheduleExpire(res.expiresIn);',
              '   }',
            ],
          },
        ],
      };
    }
    if (filePath.endsWith('session.test.ts')) {
      return {
        filePath,
        displayPath: 'src/auth/session.test.ts',
        state: 'added',
        status: 'ok',
        baselineExists: false,
        currentExists: true,
        additions: 7,
        removals: 0,
        hunks: [
          {
            oldStart: 0,
            oldLines: 0,
            newStart: 1,
            newLines: 7,
            lines: [
              "+import { describe, it, expect } from 'vitest';",
              '+',
              "+describe('session refresh', () => {",
              "+  it('clears previous timer before scheduling next', () => {",
              '+    expect(true).toBe(true);',
              '+  });',
              '+});',
            ],
          },
        ],
      };
    }
    if (filePath.endsWith('defaults.ts')) {
      return {
        filePath,
        displayPath: 'src/config/defaults.ts',
        state: 'modified',
        status: 'ok',
        baselineExists: true,
        currentExists: true,
        additions: 1,
        removals: 1,
        hunks: [
          {
            oldStart: 1,
            oldLines: 3,
            newStart: 1,
            newLines: 3,
            lines: [
              ' export const DEFAULTS = {',
              '-  timeoutMs: 15000,',
              '+  timeoutMs: 30000,',
              ' };',
            ],
          },
        ],
      };
    }
    return {
      filePath,
      displayPath: filePath,
      state: 'added',
      status: 'binary',
      baselineExists: false,
      currentExists: true,
    };
  }

  public async revertFileChanges(): Promise<readonly RevertFileItemResult[]> {
    return [];
  }

  public getForkPreview(messageUuid: string): ForkPreviewData {
    return {
      messageUuid,
      canRestoreFiles: true,
      files: [
        {
          filePath: '/workspace/sema-demo/src/auth/session.ts',
          displayPath: 'src/auth/session.ts',
          effect: 'modify',
          additions: 4,
          removals: 2,
        },
        {
          filePath: '/workspace/sema-demo/src/auth/session.test.ts',
          displayPath: 'src/auth/session.test.ts',
          effect: 'delete',
          additions: 0,
          removals: 7,
        },
        {
          filePath: '/workspace/sema-demo/assets/robot.png',
          displayPath: 'assets/robot.png',
          effect: 'delete',
          additions: 0,
          removals: 0,
          binary: true,
        },
      ],
    };
  }

  public async fork(
    messageUuid: string,
    _options?: ForkExecOptions,
  ): Promise<ForkExecResult> {
    this.store.dispatch({
      type: 'local:session:truncated',
      data: { messageUuid },
    });
    return {
      ok: true,
      sessionId: this.store.getSnapshot().sessionId,
      restoredFiles: [],
    };
  }

  public async branch(beforeMessageUuid?: string): Promise<BranchExecResult> {
    const nextId = `replay-branch-${Date.now()}`;
    if (beforeMessageUuid) {
      this.store.dispatch({
        type: 'local:session:truncated',
        data: { messageUuid: beforeMessageUuid },
      });
    }
    return { ok: true, sessionId: nextId };
  }

  public getGoal(): GoalState | null {
    return this.store.getSnapshot().goal;
  }

  public updateGoal(text: string): GoalState | null {
    const trimmed = text.trim();
    if (!trimmed) return this.getGoal();
    const prev = this.store.getSnapshot().goal;
    const now = Date.now();
    const nextGoal: GoalState = prev
      ? { ...prev, text: trimmed, updatedAt: now }
      : {
          text: trimmed,
          status: 'running',
          round: 1,
          maxRounds: 20,
          idleRounds: 0,
          createdAt: now,
          updatedAt: now,
        };
    this.store.dispatch({
      type: 'goal:update',
      data: { goal: nextGoal, reason: prev ? 'updated' : 'set' },
    });
    return nextGoal;
  }

  public pauseGoal(): GoalState | null {
    const prev = this.store.getSnapshot().goal;
    if (!prev || prev.status !== 'running') return prev;
    const nextGoal: GoalState = {
      ...prev,
      status: 'paused',
      updatedAt: Date.now(),
    };
    this.store.dispatch({
      type: 'goal:update',
      data: { goal: nextGoal, reason: 'paused' },
    });
    return nextGoal;
  }

  public resumeGoal(): GoalState | null {
    const prev = this.store.getSnapshot().goal;
    if (!prev || (prev.status !== 'paused' && prev.status !== 'blocked')) {
      return prev;
    }
    const nextGoal: GoalState = {
      ...prev,
      status: 'running',
      updatedAt: Date.now(),
    };
    this.store.dispatch({
      type: 'goal:update',
      data: { goal: nextGoal, reason: 'resumed' },
    });
    return nextGoal;
  }

  public clearGoal(): void {
    this.store.dispatch({
      type: 'goal:update',
      data: { goal: null, reason: 'cleared' },
    });
  }

  public dismissQuickChat(): void {
    this.store.dispatch({ type: 'local:quickchat:dismiss' });
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.store.dispose();
  }

  private scheduleNext(): void {
    if (
      this.disposed ||
      this.waitingForInteraction ||
      this.cursor >= this.steps.length
    ) {
      return;
    }
    if (this.instant) {
      this.drainInstant();
      return;
    }
    const step = this.steps[this.cursor];
    const delay = step.delayMs ?? 120;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.executeOneStep()) {
        this.scheduleNext();
      }
    }, delay);
  }

  private drainInstant(): void {
    while (
      !this.disposed &&
      !this.waitingForInteraction &&
      this.cursor < this.steps.length
    ) {
      this.executeOneStep();
    }
    this.store.flush(true);
  }

  private executeOneStep(): boolean {
    if (this.disposed || this.cursor >= this.steps.length) return false;
    const step = this.steps[this.cursor++];
    const ev = step.event;

    // Skip execution events for tools the user denied during replay
    if (
      (ev.type === 'tool:execution:chunk' ||
        ev.type === 'tool:execution:complete' ||
        ev.type === 'tool:execution:error') &&
      ev.data.toolId &&
      this.deniedToolIds.has(ev.data.toolId)
    ) {
      return true;
    }

    this.store.dispatch(ev);

    if (
      ev.type === 'tool:permission:request' ||
      ev.type === 'pick:option:request' ||
      ev.type === 'plan:exit:request'
    ) {
      this.waitingForInteraction = true;
      return false;
    }

    return true;
  }
}
