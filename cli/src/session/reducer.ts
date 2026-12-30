import {
  extractPasteRequestText,
  parsePasteInput,
} from '../input/pasteAttachments.js';
import { isTurnOpeningUserBlock } from './turns.js';
import type {
  AgentMode,
  AgentToolMeta,
  AssistantMessageBlock,
  BackgroundTaskItem,
  FeedBlock,
  PendingInteraction,
  PendingPermission,
  PendingPickOption,
  PendingPlanExit,
  PermissionLevel,
  SessionEvent,
  SessionSnapshot,
  ToolBlock,
  ToolFeedBlock,
} from './types.js';

export const MAX_OUTPUT_CHARS = 20_000;
const MAX_AGENT_TRACE_LINES = 80;
const MAIN_AGENT_ID = 'main';
const SKIP_COMPLETE_TOOLS = new Set(['sub_agent']);

let seqCounter = 0;
function nextId(prefix: string): string {
  seqCounter += 1;
  return `${prefix}-${seqCounter}`;
}

export function resetReducerIdCounter(): void {
  seqCounter = 0;
}

export function syncReducerIdCounterFromBlocks(
  blocks: readonly FeedBlock[],
): void {
  let maxId = seqCounter;
  for (const block of blocks) {
    const match = /-(\d+)$/.exec(block.id);
    if (match) {
      const num = Number.parseInt(match[1], 10);
      if (Number.isFinite(num) && num > maxId) {
        maxId = num;
      }
    }
  }
  seqCounter = maxId;
}

function isSubAgent(agentId?: string): boolean {
  return Boolean(agentId && agentId !== MAIN_AGENT_ID);
}

function formatSubAgentAction(toolName: string, title?: string): string {
  const cleanTitle = (title ?? '').replace(/\s+/g, ' ').trim();
  if (!cleanTitle) return toolName;
  const shortened =
    cleanTitle.length > 48 ? `${cleanTitle.slice(0, 47)}…` : cleanTitle;
  return `${toolName}(${shortened})`;
}

function updateLiveAgentBlock(
  prev: SessionSnapshot,
  taskId: string,
  updater: (meta: AgentToolMeta) => AgentToolMeta,
): SessionSnapshot {
  const idx = prev.liveBlocks.findIndex(
    (b) =>
      b.kind === 'tool' &&
      b.tool.agentMeta !== undefined &&
      (b.tool.toolId === taskId || b.tool.agentMeta.taskId === taskId),
  );
  if (idx < 0) return prev;
  const existing = prev.liveBlocks[idx] as ToolFeedBlock;
  const nextMeta = updater(existing.tool.agentMeta!);
  const nextLive = [...prev.liveBlocks];
  nextLive[idx] = {
    ...existing,
    tool: {
      ...existing.tool,
      agentMeta: nextMeta,
    },
  };
  return { ...prev, liveBlocks: nextLive };
}

function appendTrace(
  prev: readonly string[] | undefined,
  entry: string,
): readonly string[] {
  const clean = entry.replace(/\s+/g, ' ').trim();
  if (!clean) return prev ?? [];
  const next = [...(prev ?? []), clean];
  return next.length > MAX_AGENT_TRACE_LINES
    ? next.slice(next.length - MAX_AGENT_TRACE_LINES)
    : next;
}

function upsertBackgroundTask(
  tasks: readonly BackgroundTaskItem[],
  item: BackgroundTaskItem,
): BackgroundTaskItem[] {
  const idx = tasks.findIndex((t) => t.taskId === item.taskId);
  if (idx < 0) return [...tasks, item];
  const next = [...tasks];
  next[idx] = {
    ...tasks[idx],
    ...item,
    startTime: tasks[idx].startTime || item.startTime,
  };
  return next;
}

function capOutput(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return text.slice(text.length - MAX_OUTPUT_CHARS);
}

export interface InitialSnapshotOptions {
  readonly sessionId?: string;
  readonly workingDir: string;
  readonly model?: string;
  readonly availableModels?: readonly string[];
  readonly agentMode?: AgentMode;
  readonly permissionLevel?: PermissionLevel;
  readonly ready?: boolean;
}

export function createInitialSnapshot(
  opts: InitialSnapshotOptions,
): SessionSnapshot {
  return {
    sessionId: opts.sessionId ?? '',
    workingDir: opts.workingDir,
    ready: opts.ready ?? false,
    state: 'idle',
    model: opts.model ?? '',
    availableModels: opts.availableModels ?? [],
    agentMode: opts.agentMode ?? 'Agent',
    permissionLevel: opts.permissionLevel ?? 'Ask',
    committedBlocks: [],
    liveBlocks: [],
    pendingInteraction: null,
    pendingQueue: [],
    usage: null,
    todos: [],
    backgroundTasks: [],
    goal: null,
    quickChat: null,
    topic: '',
    turnCount: 0,
    lastError: null,
    autoApprovedToolIds: [],
    projectInputHistory: [],
    inputPrediction: '',
    retractedDraft: null,
  };
}

function finalizeLiveToolBlocks(
  liveBlocks: readonly FeedBlock[],
  targetStatus: 'completed' | 'error' | 'interrupted',
  now: number,
  toolId?: string,
): { remaining: FeedBlock[]; finalized: FeedBlock[] } {
  const remaining: FeedBlock[] = [];
  const finalized: FeedBlock[] = [];

  for (const block of liveBlocks) {
    if (
      block.kind === 'tool' &&
      block.tool.status === 'running' &&
      (toolId === undefined || block.tool.toolId === toolId)
    ) {
      finalized.push({
        ...block,
        tool: {
          ...block.tool,
          status: targetStatus,
          endedAt: now,
        },
      });
    } else {
      remaining.push(block);
    }
  }

  return { remaining, finalized };
}

function finalizeAllLiveBlocks(
  liveBlocks: readonly FeedBlock[],
  now: number,
  toolStatus: 'interrupted' | 'completed',
): FeedBlock[] {
  return liveBlocks.map((block) => {
    if (block.kind === 'assistant' && block.streaming) {
      return { ...block, streaming: false };
    }
    if (block.kind === 'tool' && block.tool.status === 'running') {
      return {
        ...block,
        tool: { ...block.tool, status: toolStatus, endedAt: now },
      };
    }
    return block;
  });
}

export function reduceSessionEvent(
  prev: SessionSnapshot,
  event: SessionEvent,
): SessionSnapshot {
  const now = event.timestamp ?? Date.now();

  switch (event.type) {
    case 'session:ready': {
      return {
        ...prev,
        ready: true,
        sessionId: event.data.sessionId || prev.sessionId,
        workingDir: event.data.workingDir || prev.workingDir,
        usage: event.data.usage ?? prev.usage,
        projectInputHistory: event.data.projectInputHistory
          ? [...event.data.projectInputHistory]
          : prev.projectInputHistory,
        todos: event.data.todos ? [...event.data.todos] : prev.todos,
        goal: event.data.goal !== undefined ? event.data.goal : prev.goal,
      };
    }

    case 'state:update': {
      return {
        ...prev,
        state: event.data.state,
        lastError: event.data.state === 'processing' ? null : prev.lastError,
      };
    }

    case 'input:processing': {
      const displayText = event.data.originalInput ?? event.data.input;
      const isInjected = Boolean(event.data.injected);
      const isGoalRound =
        event.data.source === 'goal' && event.data.goal?.action === 'round';
      const userBlock: FeedBlock = {
        kind: 'user',
        id: nextId('user'),
        uuid: event.data.inputId,
        text: displayText,
        ...(event.data.attachments && event.data.attachments.length > 0
          ? { attachments: event.data.attachments }
          : {}),
        ...(isInjected ? { injected: true } : {}),
        ...(event.data.source ? { source: event.data.source } : {}),
        ...(event.data.goal ? { goal: event.data.goal } : {}),
        timestamp: now,
      };
      return {
        ...prev,
        turnCount:
          isInjected || isGoalRound ? prev.turnCount : prev.turnCount + 1,
        inputPrediction: '',
        committedBlocks: [...prev.committedBlocks, userBlock],
      };
    }

    case 'input:retracted': {
      // Remove any uncommitted live streaming text produced before retraction
      const liveBlocks = prev.liveBlocks.filter((b) => b.kind !== 'assistant');
      const retractedBlock = prev.committedBlocks.find(
        (b) => b.kind === 'user' && b.uuid === event.data.inputId,
      );
      const filteredCommitted = retractedBlock
        ? prev.committedBlocks.filter(
            (b) => !(b.kind === 'user' && b.uuid === event.data.inputId),
          )
        : prev.committedBlocks;
      const shouldDecrementTurn =
        retractedBlock !== undefined && isTurnOpeningUserBlock(retractedBlock);

      const restoredPastes = parsePasteInput(event.data.input);
      const restoredText = restoredPastes
        ? (extractPasteRequestText(event.data.input) ?? '')
        : (event.data.originalInput ?? event.data.input ?? '');

      return {
        ...prev,
        turnCount: shouldDecrementTurn
          ? Math.max(0, prev.turnCount - 1)
          : prev.turnCount,
        liveBlocks,
        committedBlocks: filteredCommitted,
        retractedDraft: {
          seq: (prev.retractedDraft?.seq ?? 0) + 1,
          text: restoredText,
          pastes: restoredPastes,
        },
      };
    }

    case 'input:predict': {
      return {
        ...prev,
        inputPrediction: (event.data.prediction ?? '').trim(),
      };
    }

    case 'message:thinking:chunk': {
      const msgId = event.data.id || 'default-stream';
      const idx = prev.liveBlocks.findIndex(
        (b) => b.kind === 'assistant' && b.id === msgId,
      );
      if (idx >= 0) {
        const existing = prev.liveBlocks[idx] as AssistantMessageBlock;
        const updated: AssistantMessageBlock = {
          ...existing,
          reasoning: (existing.reasoning ?? '') + event.data.delta,
        };
        const nextLive = [...prev.liveBlocks];
        nextLive[idx] = updated;
        return { ...prev, liveBlocks: nextLive };
      }
      const created: AssistantMessageBlock = {
        kind: 'assistant',
        id: msgId,
        text: '',
        reasoning: event.data.delta,
        streaming: true,
        timestamp: now,
      };
      return { ...prev, liveBlocks: [...prev.liveBlocks, created] };
    }

    case 'message:text:chunk': {
      const msgId = event.data.id || 'default-stream';
      const idx = prev.liveBlocks.findIndex(
        (b) => b.kind === 'assistant' && b.id === msgId,
      );
      if (idx >= 0) {
        const existing = prev.liveBlocks[idx] as AssistantMessageBlock;
        const updated: AssistantMessageBlock = {
          ...existing,
          text: existing.text + event.data.delta,
        };
        const nextLive = [...prev.liveBlocks];
        nextLive[idx] = updated;
        return { ...prev, liveBlocks: nextLive };
      }
      const created: AssistantMessageBlock = {
        kind: 'assistant',
        id: msgId,
        text: event.data.delta,
        streaming: true,
        timestamp: now,
      };
      return { ...prev, liveBlocks: [...prev.liveBlocks, created] };
    }

    case 'message:complete': {
      if (isSubAgent(event.data.agentId)) {
        if (!event.data.hasToolCalls && event.data.content?.trim()) {
          return updateLiveAgentBlock(prev, event.data.agentId!, (meta) => ({
            ...meta,
            resultText: capOutput(event.data.content),
          }));
        }
        return prev;
      }
      const msgId = event.data.id || 'default-stream';
      const idx = prev.liveBlocks.findIndex(
        (b) => b.kind === 'assistant' && b.id === msgId,
      );

      const hasContent =
        Boolean(event.data.content?.trim()) || Boolean(event.data.reasoning?.trim());

      const nextLive =
        idx >= 0
          ? prev.liveBlocks.filter((_, i) => i !== idx)
          : prev.liveBlocks;

      if (!hasContent) {
        return idx >= 0 ? { ...prev, liveBlocks: nextLive } : prev;
      }

      const existing =
        idx >= 0 ? (prev.liveBlocks[idx] as AssistantMessageBlock) : undefined;
      const finalized: AssistantMessageBlock = {
        kind: 'assistant',
        id: existing?.id ?? nextId('asst'),
        text: event.data.content || existing?.text || '',
        reasoning: event.data.reasoning || existing?.reasoning,
        streaming: false,
        timestamp: existing?.timestamp ?? now,
      };

      return {
        ...prev,
        liveBlocks: nextLive,
        committedBlocks: [...prev.committedBlocks, finalized],
      };
    }

    case 'tool:permission:auto': {
      if (isSubAgent(event.data.agentId)) return prev;
      if (prev.autoApprovedToolIds.includes(event.data.toolId)) return prev;
      return {
        ...prev,
        autoApprovedToolIds: [...prev.autoApprovedToolIds, event.data.toolId],
      };
    }

    case 'tool:permission:request': {
      const pending: PendingPermission = {
        kind: 'tool_permission',
        id: nextId('perm'),
        request: event.data,
      };
      const queue = [...prev.pendingQueue, pending];
      return {
        ...prev,
        pendingQueue: queue,
        pendingInteraction: queue[0] ?? null,
      };
    }

    case 'local:permission:resolved': {
      const queue = prev.pendingQueue.filter(
        (item) =>
          !(
            item.kind === 'tool_permission' &&
            item.request.toolId === event.data.toolId
          ),
      );
      const nextCommitted = event.data.denied
        ? [
            ...prev.committedBlocks,
            {
              kind: 'tool' as const,
              id: nextId('tool-denied'),
              tool: {
                id: nextId('tb'),
                toolId: event.data.toolId,
                toolName: event.data.toolName,
                title: event.data.title,
                content:
                  event.data.selected === 'refuse'
                    ? 'User denied permission'
                    : event.data.selected,
                status: 'denied' as const,
                startedAt: now,
                endedAt: now,
              },
            },
          ]
        : prev.committedBlocks;

      return {
        ...prev,
        pendingQueue: queue,
        pendingInteraction: queue[0] ?? null,
        committedBlocks: nextCommitted,
      };
    }

    case 'tool:execution:chunk': {
      if (isSubAgent(event.data.agentId)) {
        return updateLiveAgentBlock(prev, event.data.agentId!, (meta) => ({
          ...meta,
          lastAction: formatSubAgentAction(
            event.data.toolName,
            event.data.summary || event.data.title,
          ),
        }));
      }
      const toolId = event.data.toolId;
      const delta = typeof event.data.content === 'string' ? event.data.content : '';
      const idx = prev.liveBlocks.findIndex(
        (b) => b.kind === 'tool' && b.tool.toolId === toolId,
      );

      if (idx >= 0) {
        const existing = prev.liveBlocks[idx] as ToolFeedBlock;
        const prevText =
          typeof existing.tool.content === 'string' ? existing.tool.content : '';
        const nextTool: ToolBlock = {
          ...existing.tool,
          title: event.data.title || existing.tool.title,
          summary: event.data.summary ?? existing.tool.summary,
          content: capOutput(prevText + delta),
        };
        const nextLive = [...prev.liveBlocks];
        nextLive[idx] = { ...existing, tool: nextTool };
        return { ...prev, liveBlocks: nextLive };
      }

      const autoApproved = prev.autoApprovedToolIds.includes(toolId);
      const newTool: ToolFeedBlock = {
        kind: 'tool',
        id: nextId('tool'),
        tool: {
          id: nextId('tb'),
          toolId,
          toolName: event.data.toolName,
          title: event.data.title,
          summary: event.data.summary,
          content: capOutput(delta),
          status: 'running',
          autoApproved: autoApproved || undefined,
          startedAt: now,
        },
      };
      return { ...prev, liveBlocks: [...prev.liveBlocks, newTool] };
    }

    case 'tool:execution:complete': {
      if (isSubAgent(event.data.agentId)) {
        const action = formatSubAgentAction(
          event.data.toolName,
          event.data.summary || event.data.title,
        );
        return updateLiveAgentBlock(prev, event.data.agentId!, (meta) => ({
          ...meta,
          stepCount: meta.stepCount + 1,
          lastAction: action,
          trace: appendTrace(meta.trace, `✓ ${action}`),
        }));
      }
      if (SKIP_COMPLETE_TOOLS.has(event.data.toolName)) return prev;

      const toolId = event.data.toolId;
      const idx = prev.liveBlocks.findIndex(
        (b) => b.kind === 'tool' && b.tool.toolId === toolId,
      );
      const existing = idx >= 0 ? (prev.liveBlocks[idx] as ToolFeedBlock) : undefined;
      const nextLive =
        idx >= 0 ? prev.liveBlocks.filter((_, i) => i !== idx) : prev.liveBlocks;

      const autoApproved =
        existing?.tool.autoApproved ||
        prev.autoApprovedToolIds.includes(toolId);

      const finalContent =
        typeof event.data.content === 'string'
          ? capOutput(event.data.content)
          : event.data.content;

      const completedBlock: ToolFeedBlock = {
        kind: 'tool',
        id: existing?.id ?? nextId('tool'),
        tool: {
          id: existing?.tool.id ?? nextId('tb'),
          toolId,
          toolName: event.data.toolName,
          title: event.data.title || existing?.tool.title || '',
          summary: event.data.summary ?? existing?.tool.summary,
          content: finalContent,
          status: event.data.interrupted ? 'interrupted' : 'completed',
          autoApproved: autoApproved || undefined,
          startedAt: existing?.tool.startedAt ?? now,
          endedAt: now,
        },
      };

      return {
        ...prev,
        liveBlocks: nextLive,
        committedBlocks: [...prev.committedBlocks, completedBlock],
        autoApprovedToolIds: prev.autoApprovedToolIds.filter((id) => id !== toolId),
      };
    }

    case 'tool:execution:error': {
      if (isSubAgent(event.data.agentId)) {
        const action = `${event.data.toolName} (error)`;
        return updateLiveAgentBlock(prev, event.data.agentId!, (meta) => ({
          ...meta,
          stepCount: meta.stepCount + 1,
          lastAction: action,
          trace: appendTrace(meta.trace, `✗ ${action}`),
        }));
      }

      // Force-finalize any running tool block with the same toolId so spinners never get stuck.
      const { remaining, finalized } = event.data.toolId
        ? finalizeLiveToolBlocks(prev.liveBlocks, 'error', now, event.data.toolId)
        : { remaining: prev.liveBlocks, finalized: [] };

      const errorBlock: ToolFeedBlock = {
        kind: 'tool',
        id: nextId('tool-err'),
        tool: {
          id: nextId('tb'),
          toolId: event.data.toolId,
          toolName: event.data.toolName,
          title: event.data.title,
          content: capOutput(event.data.content || 'Tool execution failed'),
          status: 'error',
          startedAt: now,
          endedAt: now,
        },
      };

      // If we finalized a matching running tool block, replace it with the error block directly
      // (carrying over its output prefix if needed) rather than emitting duplicates.
      const mergedCommitted =
        finalized.length > 0
          ? [...prev.committedBlocks, errorBlock]
          : [...prev.committedBlocks, errorBlock];

      return {
        ...prev,
        liveBlocks: remaining,
        committedBlocks: mergedCommitted,
        autoApprovedToolIds: event.data.toolId
          ? prev.autoApprovedToolIds.filter((id) => id !== event.data.toolId)
          : prev.autoApprovedToolIds,
      };
    }

    case 'task:agent:start': {
      const taskId = event.data.taskId;
      const idx = prev.liveBlocks.findIndex(
        (b) => b.kind === 'tool' && b.tool.toolId === taskId,
      );
      const meta: AgentToolMeta = {
        taskId,
        agentType: event.data.agent_type || 'Agent',
        title: event.data.title || '',
        instructions: event.data.instructions,
        background: event.data.background || undefined,
        stepCount: 0,
      };
      if (idx >= 0) {
        const existing = prev.liveBlocks[idx] as ToolFeedBlock;
        const nextLive = [...prev.liveBlocks];
        nextLive[idx] = {
          ...existing,
          tool: {
            ...existing.tool,
            title: event.data.title || existing.tool.title,
            agentMeta: { ...meta, stepCount: existing.tool.agentMeta?.stepCount ?? 0 },
          },
        };
        return { ...prev, liveBlocks: nextLive };
      }

      const agentBlock: ToolFeedBlock = {
        kind: 'tool',
        id: nextId('agent'),
        tool: {
          id: nextId('tb'),
          toolId: taskId,
          toolName: 'sub_agent',
          title: event.data.title || event.data.agent_type || 'sub_agent',
          content: '',
          status: 'running',
          startedAt: now,
          agentMeta: meta,
        },
      };
      return { ...prev, liveBlocks: [...prev.liveBlocks, agentBlock] };
    }

    case 'task:start': {
      const nextTasks = upsertBackgroundTask(prev.backgroundTasks, {
        taskId: event.data.taskId,
        pid: event.data.pid,
        type: event.data.type,
        status: event.data.status || 'running',
        command: event.data.command || event.data.taskId,
        filepath: event.data.filepath,
        agentType: event.data.agentType,
        progress: event.data.progress,
        foreground: false,
        startTime: now,
      });
      return { ...prev, backgroundTasks: nextTasks };
    }

    case 'task:progress': {
      const updated = updateLiveAgentBlock(prev, event.data.taskId, (meta) => ({
        ...meta,
        lastAction: event.data.progress || meta.lastAction,
        stepCount:
          typeof event.data.current === 'number'
            ? Math.max(meta.stepCount, event.data.current)
            : meta.stepCount,
      }));
      const idx = updated.backgroundTasks.findIndex(
        (t) => t.taskId === event.data.taskId,
      );
      if (idx < 0) return updated;
      const nextTasks = [...updated.backgroundTasks];
      nextTasks[idx] = {
        ...nextTasks[idx],
        progress: event.data.progress || nextTasks[idx].progress,
      };
      return { ...updated, backgroundTasks: nextTasks };
    }

    case 'task:transfer': {
      const updated = updateLiveAgentBlock(prev, event.data.taskId, (meta) => ({
        ...meta,
        background: true,
        lastAction: event.data.progress || meta.lastAction,
      }));
      const existingAgent = updated.liveBlocks.find(
        (b) =>
          b.kind === 'tool' &&
          (b.tool.toolId === event.data.taskId ||
            b.tool.agentMeta?.taskId === event.data.taskId),
      ) as ToolFeedBlock | undefined;
      const nextTasks = upsertBackgroundTask(updated.backgroundTasks, {
        taskId: event.data.taskId,
        pid: event.data.pid,
        type: event.data.type ?? 'SubAgent',
        status: event.data.status ?? 'running',
        command:
          event.data.command ||
          existingAgent?.tool.title ||
          event.data.taskId,
        filepath: event.data.filepath,
        agentType:
          event.data.agentType ?? existingAgent?.tool.agentMeta?.agentType,
        progress: event.data.progress,
        foreground: false,
        startTime: existingAgent?.tool.startedAt ?? now,
      });
      return { ...updated, backgroundTasks: nextTasks };
    }

    case 'task:end': {
      const idx = prev.backgroundTasks.findIndex(
        (t) => t.taskId === event.data.taskId,
      );
      const nextTasks =
        idx >= 0
          ? prev.backgroundTasks.map((t, i) =>
              i === idx
                ? {
                    ...t,
                    status: event.data.status,
                    endTime: now,
                    summary: event.data.summary || t.summary,
                  }
                : t,
            )
          : upsertBackgroundTask(prev.backgroundTasks, {
              taskId: event.data.taskId,
              type: 'RunShell',
              status: event.data.status,
              command: event.data.taskId,
              startTime: now,
              endTime: now,
              summary: event.data.summary,
            });

      const summary = (event.data.summary ?? '').trim();
      const nextCommitted = summary
        ? [
            ...prev.committedBlocks,
            {
              kind: 'system' as const,
              id: nextId('task-end'),
              level:
                event.data.status === 'failed'
                  ? ('error' as const)
                  : event.data.status === 'killed'
                    ? ('warning' as const)
                    : ('info' as const),
              title: `Background Task (${event.data.status})`,
              text: summary,
              timestamp: now,
            },
          ]
        : prev.committedBlocks;

      return {
        ...prev,
        backgroundTasks: nextTasks,
        committedBlocks: nextCommitted,
      };
    }

    case 'task:agent:end': {
      const taskId = event.data.taskId;
      const idx = prev.liveBlocks.findIndex(
        (b) => b.kind === 'tool' && b.tool.toolId === taskId,
      );
      const existing = idx >= 0 ? (prev.liveBlocks[idx] as ToolFeedBlock) : undefined;
      const nextLive =
        idx >= 0 ? prev.liveBlocks.filter((_, i) => i !== idx) : prev.liveBlocks;

      const status =
        event.data.status === 'completed'
          ? 'completed'
          : event.data.status === 'interrupted'
            ? 'interrupted'
            : 'error';
      const finalText = capOutput(
        event.data.content || existing?.tool.agentMeta?.resultText || '',
      );
      const prevMeta = existing?.tool.agentMeta;
      const nextMeta: AgentToolMeta = {
        taskId,
        agentType: prevMeta?.agentType ?? 'Agent',
        title: prevMeta?.title ?? existing?.tool.title ?? taskId,
        instructions: prevMeta?.instructions,
        background: prevMeta?.background,
        stepCount: prevMeta?.stepCount ?? 0,
        lastAction: prevMeta?.lastAction,
        resultText: finalText || prevMeta?.resultText,
        trace: prevMeta?.trace,
      };

      const completedBlock: ToolFeedBlock = {
        kind: 'tool',
        id: existing?.id ?? nextId('agent'),
        tool: {
          id: existing?.tool.id ?? nextId('tb'),
          toolId: taskId,
          toolName: 'sub_agent',
          title: nextMeta.title,
          content: finalText,
          status,
          startedAt: existing?.tool.startedAt ?? now,
          endedAt: now,
          agentMeta: nextMeta,
        },
      };

      return {
        ...prev,
        liveBlocks: nextLive,
        committedBlocks: [...prev.committedBlocks, completedBlock],
      };
    }

    case 'session:interrupted': {
      if (isSubAgent(event.data.agentId)) return prev;
      const finalizedLive = finalizeAllLiveBlocks(prev.liveBlocks, now, 'interrupted');
      const notice: FeedBlock = {
        kind: 'system',
        id: nextId('sys'),
        level: 'warning',
        text: event.data.content || '已中断当前操作。',
        timestamp: now,
      };
      return {
        ...prev,
        state: 'idle',
        liveBlocks: [],
        pendingQueue: [],
        pendingInteraction: null,
        committedBlocks: [...prev.committedBlocks, ...finalizedLive, notice],
      };
    }

    case 'session:error': {
      const finalizedLive = finalizeAllLiveBlocks(prev.liveBlocks, now, 'interrupted');
      const errText = event.data.error?.message || 'Unknown session error';
      const notice: FeedBlock = {
        kind: 'system',
        id: nextId('sys-err'),
        level: 'error',
        title: event.data.type,
        text: errText,
        timestamp: now,
      };
      return {
        ...prev,
        state: 'idle',
        liveBlocks: [],
        lastError: errText,
        committedBlocks: [...prev.committedBlocks, ...finalizedLive, notice],
      };
    }

    case 'session:cleared': {
      return {
        ...prev,
        sessionId: event.data.sessionId ?? prev.sessionId,
        state: 'idle',
        committedBlocks: [],
        liveBlocks: [],
        pendingQueue: [],
        pendingInteraction: null,
        usage: null,
        todos: [],
        backgroundTasks: [],
        goal: null,
        quickChat: null,
        topic: '',
        turnCount: 0,
        lastError: null,
        autoApprovedToolIds: [],
        inputPrediction: '',
        retractedDraft: null,
      };
    }

    case 'permissionLevel:update': {
      return {
        ...prev,
        permissionLevel: event.data.level,
      };
    }

    case 'local:mode:update': {
      return {
        ...prev,
        agentMode: event.data.mode,
      };
    }

    case 'model:update': {
      return {
        ...prev,
        model: event.data.modelName || prev.model,
        availableModels: event.data.modelList,
      };
    }

    case 'conversation:usage': {
      return {
        ...prev,
        usage: event.data.usage,
      };
    }

    case 'todos:update': {
      return {
        ...prev,
        todos: Array.isArray(event.data) ? [...event.data] : [],
      };
    }

    case 'topic:update': {
      const title = (event.data.title ?? '').trim();
      if (!title) return prev;
      return {
        ...prev,
        topic: title,
      };
    }

    case 'file:reference': {
      const refs = Array.isArray(event.data.references)
        ? event.data.references
        : [];
      if (refs.length === 0) return prev;
      const refBlock: FeedBlock = {
        kind: 'file_reference',
        id: nextId('fref'),
        references: [...refs],
        timestamp: now,
      };
      return {
        ...prev,
        committedBlocks: [...prev.committedBlocks, refBlock],
      };
    }

    case 'compact:exec': {
      const { mode, errMsg, tokenBefore, tokenCompact, compactRate, reason } =
        event.data;
      const isFailed = mode === 'failed' || Boolean(errMsg);
      const pct = Math.round(
        compactRate > 1 ? compactRate : compactRate * 100,
      );
      const modeLabel =
        mode === 'truncated' ? '截断压缩' : mode === 'failed' ? '压缩失败' : '摘要压缩';
      const detail = isFailed
        ? errMsg || '上下文压缩失败'
        : `${modeLabel}：${tokenBefore.toLocaleString()} → ${tokenCompact.toLocaleString()} tokens（缩减 ${pct}%）${reason ? ` · ${reason}` : ''}`;
      const notice: FeedBlock = {
        kind: 'system',
        id: nextId('compact'),
        level: isFailed ? 'warning' : 'info',
        title: 'Compact',
        text: detail,
        timestamp: now,
      };
      const nextUsage =
        !isFailed && prev.usage && tokenCompact > 0
          ? { ...prev.usage, useTokens: tokenCompact }
          : prev.usage;
      return {
        ...prev,
        usage: nextUsage,
        committedBlocks: [...prev.committedBlocks, notice],
      };
    }

    case 'compact:micro': {
      const {
        clearedCount,
        estimatedSavedTokens,
        estimatedTokenAfter,
        skippedFullCompact,
      } = event.data;
      const text = `微压缩清理了 ${clearedCount} 条历史工具结果，预计节省 ${estimatedSavedTokens.toLocaleString()} tokens（当前约 ${estimatedTokenAfter.toLocaleString()} tokens）${skippedFullCompact ? '，已跳过全量压缩' : ''}`;
      const notice: FeedBlock = {
        kind: 'system',
        id: nextId('mcompact'),
        level: 'info',
        title: 'Micro Compact',
        text,
        timestamp: now,
      };
      const nextUsage =
        prev.usage && estimatedTokenAfter > 0
          ? { ...prev.usage, useTokens: estimatedTokenAfter }
          : prev.usage;
      return {
        ...prev,
        usage: nextUsage,
        committedBlocks: [...prev.committedBlocks, notice],
      };
    }

    case 'pick:option:request': {
      const pending: PendingPickOption = {
        kind: 'pick_option',
        id: nextId('pick'),
        request: event.data,
      };
      const queue: readonly PendingInteraction[] = [
        ...prev.pendingQueue,
        pending,
      ];
      return {
        ...prev,
        pendingQueue: queue,
        pendingInteraction: queue[0] ?? null,
      };
    }

    case 'local:pick_option:resolved': {
      let removed = false;
      const queue = prev.pendingQueue.filter((item) => {
        if (removed || item.kind !== 'pick_option') return true;
        if (event.data.interactionId) {
          if (item.id === event.data.interactionId) {
            removed = true;
            return false;
          }
          return true;
        }
        if (item.request.agentId === event.data.agentId) {
          removed = true;
          return false;
        }
        return true;
      });
      if (event.data.answers === null) {
        return {
          ...prev,
          pendingQueue: queue,
          pendingInteraction: queue[0] ?? null,
        };
      }
      const notice: FeedBlock = {
        kind: 'system',
        id: nextId('pick-res'),
        level: 'info',
        title: 'Form',
        text: `已提交表单：\n${event.data.answers}`,
        timestamp: now,
      };
      return {
        ...prev,
        pendingQueue: queue,
        pendingInteraction: queue[0] ?? null,
        committedBlocks: [...prev.committedBlocks, notice],
      };
    }

    case 'plan:exit:request': {
      const pending: PendingPlanExit = {
        kind: 'plan_exit',
        id: nextId('plan-exit'),
        request: event.data,
      };
      const queue: readonly PendingInteraction[] = [
        ...prev.pendingQueue,
        pending,
      ];
      return {
        ...prev,
        pendingQueue: queue,
        pendingInteraction: queue[0] ?? null,
      };
    }

    case 'local:plan_exit:resolved': {
      let removed = false;
      const queue = prev.pendingQueue.filter((item) => {
        if (removed || item.kind !== 'plan_exit') return true;
        if (event.data.interactionId) {
          if (item.id === event.data.interactionId) {
            removed = true;
            return false;
          }
          return true;
        }
        if (item.request.agentId === event.data.agentId) {
          removed = true;
          return false;
        }
        return true;
      });
      const defaultLabel =
        event.data.selected === 'clearContextAndStart'
          ? '清理上下文并开始代码编辑'
          : '开始代码编辑';
      const notice: FeedBlock = {
        kind: 'system',
        id: nextId('plan-res'),
        level: 'info',
        title: 'Plan',
        text: `已退出 Plan 模式：${event.data.label || defaultLabel}`,
        timestamp: now,
      };
      return {
        ...prev,
        agentMode: 'Agent',
        pendingQueue: queue,
        pendingInteraction: queue[0] ?? null,
        committedBlocks: [...prev.committedBlocks, notice],
      };
    }

    case 'plan:implement': {
      const planPath = event.data.planFilePath || '';
      const notice: FeedBlock = {
        kind: 'system',
        id: nextId('plan-impl'),
        level: 'info',
        title: 'Plan Implement',
        text: planPath
          ? `已清理上下文，正在按计划实施（${planPath}）…`
          : '已清理上下文，正在按计划实施…',
        timestamp: now,
      };
      return {
        ...prev,
        agentMode: 'Agent',
        committedBlocks: [...prev.committedBlocks, notice],
      };
    }

    case 'hook:notice': {
      const level =
        event.data.kind === 'blocked'
          ? 'error'
          : event.data.kind === 'warning'
            ? 'warning'
            : 'info';
      const title = event.data.hookEvent ? `Hook [${event.data.hookEvent}]` : 'Hook';
      const notice: FeedBlock = {
        kind: 'system',
        id: nextId('hook'),
        level,
        title,
        text: event.data.message,
        timestamp: now,
      };
      return {
        ...prev,
        committedBlocks: [...prev.committedBlocks, notice],
      };
    }

    case 'goal:update': {
      const nextGoal = event.data.goal ?? null;
      const reason = event.data.reason;
      const nextCommitted =
        reason === 'completed'
          ? [
              ...prev.committedBlocks,
              {
                kind: 'goal_achieved' as const,
                id: nextId('goal-achieved'),
                summary: nextGoal?.summary ?? '',
                timestamp: now,
              },
            ]
          : prev.committedBlocks;
      return {
        ...prev,
        goal: nextGoal,
        committedBlocks: nextCommitted,
      };
    }

    case 'quickchat:response': {
      return {
        ...prev,
        quickChat: {
          id: nextId('qc'),
          question: event.data.question ?? '',
          content: event.data.content ?? '',
          timestamp: now,
        },
      };
    }

    case 'local:quickchat:dismiss': {
      if (!prev.quickChat) return prev;
      return {
        ...prev,
        quickChat: null,
      };
    }

    case 'local:session:truncated': {
      const idx = prev.committedBlocks.findIndex(
        (b) => isTurnOpeningUserBlock(b) && b.kind === 'user' && b.uuid === event.data.messageUuid,
      );
      if (idx < 0) return prev;
      const nextCommitted = prev.committedBlocks.slice(0, idx);
      const nextTurnCount = nextCommitted.filter((b) =>
        isTurnOpeningUserBlock(b),
      ).length;
      return {
        ...prev,
        state: 'idle',
        committedBlocks: nextCommitted,
        liveBlocks: [],
        pendingQueue: [],
        pendingInteraction: null,
        turnCount: nextTurnCount,
        inputPrediction: '',
      };
    }

    case 'local:system:notice': {
      const notice: FeedBlock = {
        kind: 'system',
        id: nextId('notice'),
        level: event.data.level,
        title: event.data.title,
        text: event.data.text,
        timestamp: now,
      };
      return {
        ...prev,
        committedBlocks: [...prev.committedBlocks, notice],
      };
    }
  }
}
