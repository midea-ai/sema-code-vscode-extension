import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Static, Text, useStdout } from 'ink';
import type { CommandRegistry } from '../commands/registry.js';
import { DEFAULT_CLI_CONFIG, type CliConfig } from '../config/cliConfig.js';
import type { AgentsManagementService } from '../features/agents/types.js';
import type { BrowserControlService } from '../features/browser-control/types.js';
import type { CronManagementService } from '../features/cron/types.js';
import type { CustomCommandsManagementService } from '../features/custom-commands/types.js';
import type { DesignManagementService } from '../features/design/types.js';
import { shouldSuggestHandoff } from '../features/handoff/handoff.js';
import type { HooksManagementService } from '../features/hooks/types.js';
import type { ImportCore } from '../features/import-config/types.js';
import type { McpManagementService } from '../features/mcp/types.js';
import type {
  CliModelData,
  ModelManagementService,
} from '../features/model/types.js';
import type { PluginsManagementService } from '../features/plugins/types.js';
import {
  buildReviewInstruction,
  resolveReviewScope,
  reviewDisplayText,
  type ReviewRequest,
} from '../features/review/review.js';
import type { RulesMemoryManagementService } from '../features/rules-memory/types.js';
import type { SkillsManagementService } from '../features/skills/types.js';
import type { UsageStatsService } from '../features/usage/types.js';
import type { TranscriptStore } from '../history/transcriptStore.js';
import type { TranscriptIndexEntry } from '../history/types.js';
import { t, type CliLang } from '../i18n/index.js';
import {
  buildSlashSuggestions,
  type SlashSuggestion,
} from '../input/completions.js';
import { FEED_ICONS, STATUS_ICONS } from '../render/icons.js';
import { buildPasteInput } from '../input/pasteAttachments.js';
import {
  sendTerminalBell,
  shouldNotifyOnPermissionRequest,
  shouldNotifyOnTurnComplete,
} from '../platform/notify.js';
import {
  nextExpandLevel,
  resolveEffectiveExpandLevel,
  type ExpandLevel,
} from '../render/expandHint.js';
import {
  groupFeedBlocks,
  groupFeedBlocksByTurns,
  isProjectFileEditToolBlock,
  splitSettledCommittedBlocks,
  type FeedRenderItem,
} from '../render/groupBlocks.js';
import {
  createThemePalette,
  resolveColor,
  type ThemeId,
  type ThemePalette,
} from '../render/theme.js';
import type { ToolRendererRegistry } from '../render/tools/types.js';
import type {
  AgentMode,
  ImageAttachmentInput,
  PermissionLevel,
  PlanExitOption,
  SessionController,
  SessionSnapshot,
} from '../session/types.js';
import {
  isTurnOpeningUserBlock,
  truncateBlocksBeforeUuid,
  type TurnItem,
} from '../session/turns.js';
import { AgentsPanel } from './AgentsPanel.js';
import { Banner } from './Banner.js';
import { BrowserPanel } from './BrowserPanel.js';
import { ChangesPanel } from './ChangesPanel.js';
import { CommandsPanel } from './CommandsPanel.js';
import { ConfigPanel } from './ConfigPanel.js';
import { CronPanel } from './CronPanel.js';
import { DesignPanel } from './DesignPanel.js';
import { FeedBlockView, GUTTER_WIDTH } from './FeedBlockView.js';
import { GoalBar } from './GoalBar.js';
import { GoalPanel } from './GoalPanel.js';
import { GroupedToolView } from './GroupedToolView.js';
import { HooksPanel } from './HooksPanel.js';
import { ImportPanel } from './ImportPanel.js';
import { McpPanel } from './McpPanel.js';
import { ModelPanel } from './ModelPanel.js';
import { PermissionPrompt } from './PermissionPrompt.js';
import { PickOptionPrompt } from './PickOptionPrompt.js';
import { PlanExitPrompt } from './PlanExitPrompt.js';
import { PluginsPanel } from './PluginsPanel.js';
import {
  ProcessingSpinner,
  getLiveThinkingSentence,
} from './ProcessingSpinner.js';
import { QuickChatPanel } from './QuickChatPanel.js';
import { ResumePanel } from './ResumePanel.js';
import { ReviewPanel } from './ReviewPanel.js';
import { RewindPanel } from './RewindPanel.js';
import {
  RulesMemoryPanel,
  type RulesMemoryTab,
} from './RulesMemoryPanel.js';
import { SkillsPanel } from './SkillsPanel.js';
import {
  StatusBar,
  type StatusBarNotice,
  type StatusBarNoticeLevel,
} from './StatusBar.js';
import { TasksPanel } from './TasksPanel.js';
import {
  TextInput,
  type RestoredDraft,
  type TextInputSubmitPayload,
} from './TextInput.js';
import { ThemePanel } from './ThemePanel.js';
import { TurnsPanel } from './TurnsPanel.js';
import { UsagePanel } from './UsagePanel.js';

type ActivePanel =
  | 'none'
  | 'resume'
  | 'model'
  | 'config'
  | 'theme'
  | 'tasks'
  | 'changes'
  | 'turns'
  | 'rewind'
  | 'goal'
  | 'quickchat'
  | 'review'
  | 'mcp'
  | 'skills'
  | 'agents'
  | 'commands'
  | 'rules_memory'
  | 'hooks'
  | 'plugins'
  | 'cron'
  | 'usage'
  | 'design'
  | 'import'
  | 'browser';

export interface AppProps {
  readonly pkgName: string;
  readonly pkgVersion: string;
  readonly controller: SessionController;
  readonly commands: CommandRegistry;
  readonly registry: ToolRendererRegistry;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly showThinkingText: boolean;
  readonly initialConfig?: CliConfig;
  readonly semaRootDir: string;
  readonly transcriptStore?: TranscriptStore;
  readonly modelService?: ModelManagementService;
  readonly mcpService?: McpManagementService;
  readonly skillsService?: SkillsManagementService;
  readonly agentsService?: AgentsManagementService;
  readonly commandsService?: CustomCommandsManagementService;
  readonly rulesMemoryService?: RulesMemoryManagementService;
  readonly hooksService?: HooksManagementService;
  readonly pluginsService?: PluginsManagementService;
  readonly cronService?: CronManagementService;
  readonly usageService?: UsageStatsService;
  readonly designService?: DesignManagementService;
  readonly importCore?: ImportCore;
  readonly browserService?: BrowserControlService;
  readonly initialResumeOpen?: boolean;
  readonly extraSlashSuggestions?: readonly SlashSuggestion[];
  readonly onRefreshSlashSuggestions?: () => Promise<readonly SlashSuggestion[]>;
  readonly replayMode?: boolean;
  readonly noModelWarning?: string;
  readonly onUpdateConfig?: (patch: Partial<CliConfig>) => CliConfig;
  readonly onSwitchSession?: (sessionId: string) => Promise<SessionController>;
  readonly onCreateNewSession?: (opts?: {
    readonly agentMode?: AgentMode;
    readonly permissionLevel?: PermissionLevel;
    readonly model?: string;
  }) => Promise<SessionController>;
  readonly onDeleteSession?: (sessionId: string) => void;
  readonly onFlushTranscript?: () => void;
  readonly onClearScreen?: () => void;
  readonly onRequestExit: () => void;
}

type StaticItem =
  | { readonly kind: 'banner'; readonly id: string }
  | {
      readonly kind: 'render_item';
      readonly id: string;
      readonly item: FeedRenderItem;
      readonly isLast: boolean;
      readonly inLastTurn: boolean;
      readonly compactBottom?: boolean;
    };

export const App: React.FC<AppProps> = ({
  pkgName: _pkgName,
  pkgVersion,
  controller: initialController,
  commands,
  registry,
  theme: initialTheme,
  lang: initialLang,
  showThinkingText: initialShowThinkingText,
  initialConfig,
  semaRootDir,
  transcriptStore,
  modelService,
  mcpService,
  skillsService,
  agentsService,
  commandsService,
  rulesMemoryService,
  hooksService,
  pluginsService,
  cronService,
  usageService,
  designService,
  importCore,
  browserService,
  initialResumeOpen = false,
  extraSlashSuggestions,
  onRefreshSlashSuggestions,
  replayMode = false,
  noModelWarning,
  onUpdateConfig,
  onSwitchSession,
  onCreateNewSession,
  onDeleteSession,
  onFlushTranscript,
  onClearScreen,
  onRequestExit,
}) => {
  const { stdout } = useStdout();
  const initialCols =
    stdout?.columns && stdout.columns > 20 ? stdout.columns : 80;
  const [terminalWidth, setTerminalWidth] = useState(initialCols);
  const [controller, setController] =
    useState<SessionController>(initialController);

  const [cliConfig, setCliConfig] = useState<CliConfig>(
    () =>
      initialConfig ?? {
        ...DEFAULT_CLI_CONFIG,
        lang: initialLang,
        showThinkingText: initialShowThinkingText,
        theme: initialTheme.id,
      },
  );
  const activeTheme = useMemo(
    () =>
      cliConfig.theme === initialTheme.id && !initialConfig
        ? initialTheme
        : createThemePalette(cliConfig.theme),
    [cliConfig.theme, initialConfig, initialTheme],
  );
  const activeLang: CliLang = cliConfig.lang;
  const activeShowThinkingText = cliConfig.showThinkingText;

  const [activePanel, setActivePanel] = useState<ActivePanel>(
    initialResumeOpen ? 'resume' : 'none',
  );
  const [modelWizardMode, setModelWizardMode] = useState(false);
  const [rulesMemoryTab, setRulesMemoryTab] = useState<RulesMemoryTab>('rules');
  const [dynamicSlashSuggestions, setDynamicSlashSuggestions] = useState<
    readonly SlashSuggestion[]
  >(() => extraSlashSuggestions ?? []);

  useEffect(() => {
    if (extraSlashSuggestions) {
      setDynamicSlashSuggestions(extraSlashSuggestions);
    }
  }, [extraSlashSuggestions]);

  const handleRefreshSlashSuggestions = useCallback(() => {
    if (!onRefreshSlashSuggestions) return;
    void onRefreshSlashSuggestions()
      .then((next) => {
        setDynamicSlashSuggestions(next);
      })
      .catch(() => {
        // Ignore refresh failures
      });
  }, [onRefreshSlashSuggestions]);

  const [resumeEntries, setResumeEntries] = useState<
    readonly TranscriptIndexEntry[]
  >(
    () =>
      transcriptStore?.listEntries({
        workingDir: initialController.getSnapshot().workingDir,
      }) ?? [],
  );
  const [viewState, setViewState] = useState<{
    readonly snapshot: SessionSnapshot;
    readonly repaintGen: number;
  }>(() => ({
    snapshot: initialController.getSnapshot(),
    repaintGen: 0,
  }));
  const { snapshot, repaintGen } = viewState;
  const prevCommittedLenRef = useRef(snapshot.committedBlocks.length);
  const prevRetractSeqRef = useRef(snapshot.retractedDraft?.seq ?? 0);
  const prevControllerRef = useRef(controller);
  const lastPaintedColsRef = useRef(initialCols);
  const resizeTimerRef = useRef<NodeJS.Timeout | null>(null);
  const onClearScreenRef = useRef(onClearScreen);
  onClearScreenRef.current = onClearScreen;

  const [expandLevel, setExpandLevel] = useState<ExpandLevel>('collapsed');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [hasInputDraft, setHasInputDraft] = useState(false);
  const [dismissedUsageKey, setDismissedUsageKey] = useState<string | null>(
    null,
  );
  const usageKey =
    snapshot.usage && snapshot.usage.maxTokens > 0
      ? `${snapshot.usage.useTokens}/${snapshot.usage.maxTokens}`
      : null;
  const usageKeyRef = useRef<string | null>(usageKey);
  usageKeyRef.current = usageKey;
  const [restoredDraft, setRestoredDraft] = useState<RestoredDraft | null>(null);
  const restoredDraftSeqRef = useRef(0);
  const [statusNotice, setStatusNotice] = useState<StatusBarNotice | null>(null);

  const isSpinnerVisible =
    snapshot.state === 'processing' && !snapshot.pendingInteraction;
  const [spinnerAccumulatedSeconds, setSpinnerAccumulatedSeconds] = useState(0);
  const spinnerStartTimeRef = useRef(0);

  useEffect(() => {
    if (snapshot.state !== 'processing') {
      spinnerStartTimeRef.current = 0;
      setSpinnerAccumulatedSeconds(0);
      return;
    }
    if (isSpinnerVisible) {
      spinnerStartTimeRef.current = Date.now();
    } else if (spinnerStartTimeRef.current > 0) {
      const elapsed = Math.floor(
        (Date.now() - spinnerStartTimeRef.current) / 1000,
      );
      setSpinnerAccumulatedSeconds((prev) => prev + elapsed);
      spinnerStartTimeRef.current = 0;
    }
  }, [snapshot.state, isSpinnerVisible]);
  const statusNoticeTimerRef = useRef<NodeJS.Timeout | null>(null);
  const prevSessionStateRef = useRef(snapshot.state);
  const processingStartedAtRef = useRef<number | null>(
    snapshot.state === 'processing' ? Date.now() : null,
  );
  const lastNotifiedPermIdRef = useRef<string | null>(null);
  const lastQuickChatIdRef = useRef<string | null>(snapshot.quickChat?.id ?? null);

  const triggerRepaint = useCallback(() => {
    onClearScreenRef.current?.();
    setViewState((prev) => ({
      snapshot: prev.snapshot,
      repaintGen: prev.repaintGen + 1,
    }));
  }, []);

  const clearStatusNotice = useCallback(() => {
    if (statusNoticeTimerRef.current) {
      clearTimeout(statusNoticeTimerRef.current);
      statusNoticeTimerRef.current = null;
    }
    setStatusNotice(null);
  }, []);

  const showStatusNotice = useCallback(
    (text: string, level: StatusBarNoticeLevel = 'info') => {
      if (statusNoticeTimerRef.current) {
        clearTimeout(statusNoticeTimerRef.current);
        statusNoticeTimerRef.current = null;
      }
      setStatusNotice({ text, level });
      const durationMs =
        level === 'error' || level === 'warning' ? 5000 : 3000;
      statusNoticeTimerRef.current = setTimeout(() => {
        statusNoticeTimerRef.current = null;
        setStatusNotice(null);
      }, durationMs);
    },
    [],
  );

  useEffect(() => {
    if (activePanel !== 'none') {
      clearStatusNotice();
    }
  }, [activePanel, clearStatusNotice]);

  useEffect(() => {
    return () => {
      if (statusNoticeTimerRef.current) {
        clearTimeout(statusNoticeTimerRef.current);
        statusNoticeTimerRef.current = null;
      }
    };
  }, []);

  const handleDraftChange = useCallback(
    (hasDraft: boolean) => {
      setHasInputDraft(hasDraft);
      if (hasDraft) {
        clearStatusNotice();
        if (usageKeyRef.current) {
          setDismissedUsageKey(usageKeyRef.current);
        }
      }
    },
    [clearStatusNotice],
  );

  // Track turn transitions for terminal bell notification
  useEffect(() => {
    const prev = prevSessionStateRef.current;
    prevSessionStateRef.current = snapshot.state;

    if (prev !== 'processing' && snapshot.state === 'processing') {
      processingStartedAtRef.current = Date.now();
    } else if (prev === 'processing' && snapshot.state === 'idle') {
      const startedAt = processingStartedAtRef.current;
      processingStartedAtRef.current = null;

      if (startedAt !== null) {
        const durationMs = Date.now() - startedAt;
        if (
          shouldNotifyOnTurnComplete({
            enabled: cliConfig.notifyOnComplete,
            durationMs,
            replayMode,
          })
        ) {
          sendTerminalBell(stdout);
        }
      }
    }
  }, [
    cliConfig.notifyOnComplete,
    replayMode,
    snapshot.state,
    stdout,
  ]);

  // Trigger terminal bell when a new tool permission prompt requires user action
  useEffect(() => {
    const pending = snapshot.pendingInteraction;
    if (!pending || pending.kind !== 'tool_permission') return;
    if (lastNotifiedPermIdRef.current === pending.id) return;
    lastNotifiedPermIdRef.current = pending.id;
    if (
      shouldNotifyOnPermissionRequest({
        enabled: cliConfig.notifyOnComplete,
        replayMode,
      })
    ) {
      sendTerminalBell(stdout);
    }
  }, [cliConfig.notifyOnComplete, replayMode, snapshot.pendingInteraction, stdout]);

  // Auto-open QuickChat panel whenever a new quickchat:response arrives
  useEffect(() => {
    const qc = snapshot.quickChat;
    if (!qc) return;
    if (lastQuickChatIdRef.current === qc.id) return;
    lastQuickChatIdRef.current = qc.id;
    setActivePanel('quickchat');
  }, [snapshot.quickChat]);

  useEffect(() => {
    if (prevControllerRef.current !== controller) {
      prevControllerRef.current = controller;
      const fresh = controller.getSnapshot();
      prevCommittedLenRef.current = fresh.committedBlocks.length;
      prevRetractSeqRef.current = fresh.retractedDraft?.seq ?? 0;
      onClearScreenRef.current?.();
      setViewState((prev) => ({
        snapshot: fresh,
        repaintGen: prev.repaintGen + 1,
      }));
    }

    const unsub = controller.subscribe((next) => {
      const nextRetractSeq = next.retractedDraft?.seq ?? 0;
      const shrunk = next.committedBlocks.length < prevCommittedLenRef.current;
      const retracted = nextRetractSeq !== prevRetractSeqRef.current;
      prevCommittedLenRef.current = next.committedBlocks.length;
      prevRetractSeqRef.current = nextRetractSeq;

      if (shrunk || retracted) {
        onClearScreenRef.current?.();
        setViewState((prev) => ({
          snapshot: next,
          repaintGen: prev.repaintGen + 1,
        }));
      } else {
        setViewState((prev) => ({
          snapshot: next,
          repaintGen: prev.repaintGen,
        }));
      }
    });
    return unsub;
  }, [controller]);

  useEffect(() => {
    if (!stdout) return;
    const onResize = () => {
      if (resizeTimerRef.current) {
        clearTimeout(resizeTimerRef.current);
      }
      // Debounce rapid window drag resize; once width settles (whether narrowed
      // or widened), clear terminal and repaint <Static> + Live at the new width.
      resizeTimerRef.current = setTimeout(() => {
        resizeTimerRef.current = null;
        const settledCols =
          stdout.columns && stdout.columns > 20 ? stdout.columns : 80;
        if (settledCols === lastPaintedColsRef.current) {
          return;
        }
        lastPaintedColsRef.current = settledCols;
        onClearScreenRef.current?.();
        setTerminalWidth(settledCols);
        setViewState((prev) => ({
          snapshot: prev.snapshot,
          repaintGen: prev.repaintGen + 1,
        }));
      }, 120);
    };
    stdout.on('resize', onResize);
    return () => {
      stdout.off('resize', onResize);
      if (resizeTimerRef.current) {
        clearTimeout(resizeTimerRef.current);
        resizeTimerRef.current = null;
      }
    };
  }, [stdout]);

  // When a new user turn begins and the previous turn had standalone project file edits,
  // repaint Static once so those older edits fold into mixed tool groups (matching VSCode).
  const prevUserCountRef = useRef<number>(0);
  useEffect(() => {
    let userCount = 0;
    let prevTurnStart = 0;
    let lastUserIdx = -1;
    for (let i = 0; i < snapshot.committedBlocks.length; i++) {
      if (snapshot.committedBlocks[i].kind === 'user') {
        prevTurnStart = lastUserIdx === -1 ? 0 : lastUserIdx;
        lastUserIdx = i;
        userCount += 1;
      }
    }
    const prevCount = prevUserCountRef.current;
    prevUserCountRef.current = userCount;
    if (prevCount > 0 && userCount > prevCount && lastUserIdx > 0) {
      const prevTurnBlocks = snapshot.committedBlocks.slice(
        prevTurnStart,
        lastUserIdx,
      );
      const prevTurnNeedsFold =
        prevTurnBlocks.some(
          (b) =>
            isProjectFileEditToolBlock(b) ||
            (b.kind === 'tool' && b.tool.toolName === 'edit_notebook'),
        ) ||
        prevTurnBlocks[prevTurnBlocks.length - 1]?.kind === 'tool';
      if (prevTurnNeedsFold) {
        triggerRepaint();
      }
    }
  }, [snapshot.committedBlocks, triggerRepaint]);

  const { staticItems, liveItems } = useMemo(() => {
    const { settled, trailingOpen } = splitSettledCommittedBlocks(
      snapshot.committedBlocks,
      snapshot.state === 'processing',
    );
    const settledItems = groupFeedBlocksByTurns(settled, { tailClosed: true });
    const nextLive = groupFeedBlocks([...trailingOpen, ...snapshot.liveBlocks], {
      tailClosed: false,
      groupEdits: false,
    });
    const liveHasUser = nextLive.some(
      (i) => i.kind === 'block' && i.block.kind === 'user',
    );
    let lastUserSettledIdx = -1;
    for (let i = settledItems.length - 1; i >= 0; i--) {
      const entry = settledItems[i];
      if (entry.kind === 'block' && entry.block.kind === 'user') {
        lastUserSettledIdx = i;
        break;
      }
    }
    const nextStatic: StaticItem[] = [
      { kind: 'banner', id: `banner-${repaintGen}` },
      ...settledItems.map((item, idx) => {
        const nextItem = settledItems[idx + 1] ?? nextLive[0];
        const compactBottom =
          item.kind === 'block' &&
          item.block.kind === 'user' &&
          nextItem?.kind === 'block' &&
          nextItem.block.kind === 'file_reference';
        return {
          kind: 'render_item' as const,
          id: `${repaintGen}-${item.id}`,
          item,
          isLast: nextLive.length === 0 && idx === settledItems.length - 1,
          inLastTurn: !liveHasUser && idx > lastUserSettledIdx,
          compactBottom,
        };
      }),
    ];
    return { staticItems: nextStatic, liveItems: nextLive };
  }, [snapshot.committedBlocks, snapshot.liveBlocks, snapshot.state, repaintGen]);

  const hasToolGroups = useMemo(
    () =>
      staticItems.some(
        (i) =>
          i.kind === 'render_item' &&
          (i.item.kind === 'tool_group' || i.item.kind === 'mcp_run'),
      ) ||
      liveItems.some((i) => i.kind === 'tool_group' || i.kind === 'mcp_run'),
    [staticItems, liveItems],
  );

  const effectiveExpandLevel = resolveEffectiveExpandLevel(
    expandLevel,
    hasToolGroups,
  );
  const isFullExpanded = effectiveExpandLevel === 'full';

  const prevHasToolGroupsRef = useRef(hasToolGroups);
  useEffect(() => {
    if (prevHasToolGroupsRef.current !== hasToolGroups) {
      prevHasToolGroupsRef.current = hasToolGroups;
      if (!hasToolGroups && expandLevel === 'steps') {
        setExpandLevel('collapsed');
      }
      triggerRepaint();
    }
  }, [hasToolGroups, expandLevel, triggerRepaint]);

  const handleToggleExpand = useCallback(() => {
    setExpandLevel((prev) => nextExpandLevel(prev, hasToolGroups));
    triggerRepaint();
  }, [hasToolGroups, triggerRepaint]);

  const slashSuggestions = useMemo(
    () => buildSlashSuggestions(commands, dynamicSlashSuggestions),
    [commands, dynamicSlashSuggestions],
  );

  const refreshResumeEntries = useCallback(() => {
    setResumeEntries(
      transcriptStore?.listEntries({ workingDir: snapshot.workingDir }) ?? [],
    );
  }, [snapshot.workingDir, transcriptStore]);

  const handleOpenResumePicker = useCallback(() => {
    onFlushTranscript?.();
    refreshResumeEntries();
    setActivePanel('resume');
  }, [onFlushTranscript, refreshResumeEntries]);

  const handleOpenModelPanel = useCallback(
    (opts?: { readonly wizard?: boolean }) => {
      setModelWizardMode(Boolean(opts?.wizard));
      setActivePanel('model');
    },
    [],
  );

  const handleOpenConfigPanel = useCallback(() => {
    setActivePanel('config');
  }, []);

  const handleOpenThemePanel = useCallback(() => {
    setActivePanel('theme');
  }, []);

  const handleOpenTasksPanel = useCallback(() => {
    setActivePanel('tasks');
  }, []);

  const handleOpenChangesPanel = useCallback(() => {
    setActivePanel('changes');
  }, []);

  const handleOpenTurnsPanel = useCallback(() => {
    setActivePanel('turns');
  }, []);

  const handleOpenRewindPanel = useCallback(() => {
    setActivePanel('rewind');
  }, []);

  const handleOpenGoalPanel = useCallback(() => {
    setActivePanel('goal');
  }, []);

  const handleOpenQuickChatPanel = useCallback(() => {
    setActivePanel('quickchat');
  }, []);

  const handleOpenReviewPanel = useCallback(() => {
    setActivePanel('review');
  }, []);

  const handleOpenMcpPanel = useCallback(() => {
    setActivePanel('mcp');
  }, []);

  const handleOpenSkillsPanel = useCallback(() => {
    setActivePanel('skills');
  }, []);

  const handleOpenAgentsPanel = useCallback(() => {
    setActivePanel('agents');
  }, []);

  const handleOpenCommandsPanel = useCallback(() => {
    setActivePanel('commands');
  }, []);

  const handleOpenRulesMemoryPanel = useCallback(
    (initialTab: RulesMemoryTab = 'rules') => {
      setRulesMemoryTab(initialTab);
      setActivePanel('rules_memory');
    },
    [],
  );

  const handleOpenHooksPanel = useCallback(() => {
    setActivePanel('hooks');
  }, []);

  const handleOpenPluginsPanel = useCallback(() => {
    setActivePanel('plugins');
  }, []);

  const handleOpenCronPanel = useCallback(() => {
    setActivePanel('cron');
  }, []);

  const handleOpenUsagePanel = useCallback(() => {
    setActivePanel('usage');
  }, []);

  const handleOpenDesignPanel = useCallback(() => {
    setActivePanel('design');
  }, []);

  const handleOpenImportPanel = useCallback(() => {
    setActivePanel('import');
  }, []);

  const handleOpenBrowserPanel = useCallback(() => {
    setActivePanel('browser');
  }, []);

  const handleSetBrowserControl = useCallback(
    async (action: 'on' | 'off' | 'status') => {
      if (!browserService) {
        return {
          message: t(activeLang, 'cmd.browser.unavailable'),
          level: 'warning' as const,
        };
      }
      if (action === 'status') {
        const st = await browserService.getStatus();
        return {
          message: t(activeLang, 'browser.msg.status', {
            state: t(activeLang, st.enabled ? 'res.enabled' : 'res.disabled'),
            mcp: t(
              activeLang,
              st.mcpInstalled ? 'browser.installed' : 'browser.notInstalled',
            ),
            skill: t(
              activeLang,
              st.skillInstalled ? 'browser.installed' : 'browser.notInstalled',
            ),
          }),
          level: 'info' as const,
        };
      }
      const next = await browserService.setEnabled(action === 'on');
      handleRefreshSlashSuggestions();
      return {
        message: t(
          activeLang,
          next.enabled ? 'browser.msg.enabled' : 'browser.msg.disabled',
        ),
        level: 'info' as const,
      };
    },
    [activeLang, browserService, handleRefreshSlashSuggestions],
  );

  const handleForkTurn = useCallback(
    async (turn: TurnItem, restoreFiles: boolean) => {
      if (!turn.uuid || !controller.fork) {
        controller.appendSystemNotice(
          t(activeLang, 'turns.msg.unsupported'),
          'warning',
        );
        setActivePanel('none');
        return;
      }
      try {
        const result = await controller.fork(turn.uuid, { restoreFiles });
        setActivePanel('none');
        if (!result.ok) {
          controller.appendSystemNotice(
            t(activeLang, 'turns.msg.forkFailed', { error: result.error }),
            'error',
            'Fork',
          );
          return;
        }
        onFlushTranscript?.();
        controller.appendSystemNotice(
          restoreFiles
            ? t(activeLang, 'turns.msg.forkedWithFiles', {
                index: turn.index,
                count: result.restoredFiles.length,
              })
            : t(activeLang, 'turns.msg.forkedOnly', { index: turn.index }),
          'muted',
          'Fork',
        );
      } catch (err) {
        setActivePanel('none');
        const msg = err instanceof Error ? err.message : String(err);
        controller.appendSystemNotice(
          t(activeLang, 'turns.msg.forkFailed', { error: msg }),
          'error',
          'Fork',
        );
      }
    },
    [
      activeLang,
      controller,
      onFlushTranscript,
    ],
  );

  const handleRewindTurn = useCallback(
    async (turn: TurnItem, restoreFiles: boolean) => {
      if (!turn.uuid || !controller.fork) {
        controller.appendSystemNotice(
          t(activeLang, 'turns.msg.unsupported'),
          'warning',
        );
        setActivePanel('none');
        return;
      }
      try {
        const result = await controller.fork(turn.uuid, { restoreFiles });
        setActivePanel('none');
        if (!result.ok) {
          controller.appendSystemNotice(
            t(activeLang, 'turns.msg.forkFailed', { error: result.error }),
            'error',
            'Rewind',
          );
          return;
        }
        onFlushTranscript?.();
        if (turn.rawText || (turn.pastes && turn.pastes.length > 0)) {
          restoredDraftSeqRef.current += 1;
          setRestoredDraft({
            seq: restoredDraftSeqRef.current,
            text: turn.rawText,
            ...(turn.pastes && turn.pastes.length > 0
              ? { pastes: turn.pastes }
              : {}),
          });
        }
        controller.appendSystemNotice(
          restoreFiles
            ? t(activeLang, 'turns.msg.forkedWithFiles', {
                index: turn.index,
                count: result.restoredFiles.length,
              })
            : t(activeLang, 'turns.msg.forkedOnly', { index: turn.index }),
          'muted',
          'Rewind',
        );
      } catch (err) {
        setActivePanel('none');
        const msg = err instanceof Error ? err.message : String(err);
        controller.appendSystemNotice(
          t(activeLang, 'turns.msg.forkFailed', { error: msg }),
          'error',
          'Rewind',
        );
      }
    },
    [activeLang, controller, onFlushTranscript],
  );

  const handleBranchTurn = useCallback(
    async (turn: TurnItem) => {
      if (!turn.uuid || !controller.branch) {
        controller.appendSystemNotice(
          t(activeLang, 'turns.msg.unsupported'),
          'warning',
        );
        setActivePanel('none');
        return;
      }
      onFlushTranscript?.();
      try {
        const result = await controller.branch(turn.uuid);
        setActivePanel('none');
        if (!result.ok) {
          controller.appendSystemNotice(
            t(activeLang, 'turns.msg.branchFailed', { error: result.error }),
            'error',
            'Branch',
          );
          return;
        }
        const currentSnap = controller.getSnapshot();
        if (transcriptStore) {
          const truncatedBlocks = truncateBlocksBeforeUuid(
            currentSnap.committedBlocks,
            turn.uuid,
          );
          const branchSnapshot: SessionSnapshot = {
            ...currentSnap,
            sessionId: result.sessionId,
            state: 'idle',
            committedBlocks: truncatedBlocks,
            liveBlocks: [],
            pendingInteraction: null,
            pendingQueue: [],
            backgroundTasks: [],
            quickChat: null,
            turnCount: truncatedBlocks.filter((b) =>
              isTurnOpeningUserBlock(b),
            ).length,
            inputPrediction: '',
            retractedDraft: null,
          };
          transcriptStore.saveSnapshot(branchSnapshot, { force: true });
        }
        if (onSwitchSession) {
          const nextCtrl = await onSwitchSession(result.sessionId);
          setController(nextCtrl);
          nextCtrl.appendSystemNotice(
            t(activeLang, 'turns.msg.branched', {
              index: turn.index,
              sessionId: result.sessionId.slice(0, 8),
            }),
            'muted',
            'Branch',
          );
        } else {
          controller.appendSystemNotice(
            t(activeLang, 'turns.msg.branched', {
              index: turn.index,
              sessionId: result.sessionId.slice(0, 8),
            }),
            'muted',
            'Branch',
          );
        }
      } catch (err) {
        setActivePanel('none');
        const msg = err instanceof Error ? err.message : String(err);
        controller.appendSystemNotice(
          t(activeLang, 'turns.msg.branchFailed', { error: msg }),
          'error',
          'Branch',
        );
      }
    },
    [
      activeLang,
      controller,
      onFlushTranscript,
      onSwitchSession,
      transcriptStore,
    ],
  );

  const handleUpdateConfig = useCallback(
    (patch: Partial<CliConfig>) => {
      const next = onUpdateConfig
        ? onUpdateConfig(patch)
        : { ...cliConfig, ...patch };
      const needsRepaint =
        next.theme !== cliConfig.theme ||
        next.lang !== cliConfig.lang ||
        next.showThinkingText !== cliConfig.showThinkingText;
      setCliConfig(next);
      if (needsRepaint) {
        triggerRepaint();
      }
    },
    [cliConfig, onUpdateConfig, triggerRepaint],
  );

  const handleModelListChanged = useCallback(
    (data: CliModelData) => {
      const current = controller.getSnapshot().model;
      const nextActive =
        current && data.modelList.includes(current)
          ? current
          : data.modelName || data.taskConfig.main || '';
      controller.syncModelState?.(nextActive, data.modelList);
    },
    [controller],
  );

  const handleResumeSession = useCallback(
    async (sessionId: string) => {
      if (!onSwitchSession) {
        controller.appendSystemNotice(
          t(activeLang, 'app.resumeUnavailable'),
          'warning',
        );
        return;
      }
      if (sessionId === controller.getSnapshot().sessionId) {
        setActivePanel('none');
        showStatusNotice(t(activeLang, 'app.resumeAlreadyActive'), 'info');
        return;
      }
      setActivePanel('none');
      try {
        const nextController = await onSwitchSession(sessionId);
        setController(nextController);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        controller.appendSystemNotice(
          t(activeLang, 'app.resumeFailed', { error: msg }),
          'error',
          'Resume',
        );
      }
    },
    [activeLang, controller, onSwitchSession, showStatusNotice],
  );

  const handleRenameSession = useCallback(
    (sessionId: string, newTitle: string) => {
      transcriptStore?.renameSession(sessionId, newTitle);
      refreshResumeEntries();
    },
    [refreshResumeEntries, transcriptStore],
  );

  const handleDeleteSession = useCallback(
    (sessionId: string) => {
      if (onDeleteSession) {
        onDeleteSession(sessionId);
      } else {
        transcriptStore?.deleteSession(sessionId);
      }
      refreshResumeEntries();
    },
    [onDeleteSession, refreshResumeEntries, transcriptStore],
  );

  const needsModelSetup = !snapshot.model && !replayMode;

  const handleStartReview = useCallback(
    async (request: Exclude<ReviewRequest, { kind: 'invalid' }>) => {
      setActivePanel('none');
      if (needsModelSetup) {
        if (modelService) {
          controller.appendSystemNotice(
            t(activeLang, 'app.noModelSubmitHint'),
            'warning',
            'Model',
          );
          handleOpenModelPanel({ wizard: true });
        } else {
          controller.appendSystemNotice(
            noModelWarning || t(activeLang, 'app.noModelBanner'),
            'warning',
            'Model',
          );
        }
        return;
      }

      const snap = controller.getSnapshot();
      if (snap.state !== 'idle') {
        controller.appendSystemNotice(
          t(activeLang, 'review.error.sessionBusy'),
          'warning',
          'Review',
        );
        return;
      }
      if (snap.agentMode !== 'Agent') {
        controller.appendSystemNotice(
          t(activeLang, 'review.error.notAgentMode'),
          'warning',
          'Review',
        );
        return;
      }

      const resolved = await resolveReviewScope(snap.workingDir, request);
      if (!resolved.ok) {
        const keyMap = {
          noGit: 'review.error.noGit',
          noRepo: 'review.error.noRepo',
          noChanges: 'review.error.noChanges',
          commitNotFound: 'review.error.commitNotFound',
        } as const;
        controller.appendSystemNotice(
          t(activeLang, keyMap[resolved.reason]),
          'warning',
          'Review',
        );
        return;
      }

      const { scope } = resolved;
      const title =
        scope.kind === 'uncommitted'
          ? t(activeLang, 'review.taskTitle.uncommitted')
          : scope.kind === 'commit'
            ? t(activeLang, 'review.taskTitle.commit', {
                hash: scope.hash.slice(0, 7),
              })
            : t(activeLang, 'review.taskTitle.range', {
                from: scope.fromShort,
                to: scope.toShort,
              });

      const instruction = buildReviewInstruction(
        scope,
        title,
        t(activeLang, 'review.doneLine'),
      );
      controller.sendInput(instruction, reviewDisplayText(scope));
    },
    [
      activeLang,
      controller,
      handleOpenModelPanel,
      modelService,
      needsModelSetup,
      noModelWarning,
    ],
  );

  const handleStartHandoff = useCallback(
    (focus: string) => {
      if (needsModelSetup) {
        if (modelService) {
          controller.appendSystemNotice(
            t(activeLang, 'app.noModelSubmitHint'),
            'warning',
            'Model',
          );
          handleOpenModelPanel({ wizard: true });
        } else {
          controller.appendSystemNotice(
            noModelWarning || t(activeLang, 'app.noModelBanner'),
            'warning',
            'Model',
          );
        }
        return;
      }

      const snap = controller.getSnapshot();
      if (snap.state !== 'idle') {
        controller.appendSystemNotice(
          t(activeLang, 'handoff.error.busy'),
          'warning',
          'Handoff',
        );
        return;
      }

      const hasContent = snap.committedBlocks.some(
        (b) => b.kind === 'user' || b.kind === 'assistant',
      );
      if (!hasContent) {
        controller.appendSystemNotice(
          t(activeLang, 'handoff.error.emptySession'),
          'warning',
          'Handoff',
        );
        return;
      }

      if (!controller.startHandoff) {
        controller.appendSystemNotice(
          t(activeLang, 'handoff.error.unavailable'),
          'warning',
          'Handoff',
        );
        return;
      }

      const displayText = focus ? `/handoff ${focus}` : '/handoff';
      controller.startHandoff(focus, displayText, activeLang);
    },
    [
      activeLang,
      controller,
      handleOpenModelPanel,
      modelService,
      needsModelSetup,
      noModelWarning,
    ],
  );

  // Listen for completed /handoff turn and transition automatically to a fresh session
  useEffect(() => {
    if (!controller.onHandoffReady) return;
    return controller.onHandoffReady((data) => {
      onFlushTranscript?.();
      if (!onCreateNewSession) {
        controller.appendSystemNotice(
          t(activeLang, 'handoff.readyManual', { prompt: data.prompt }),
          'info',
          'Handoff',
        );
        return;
      }
      void onCreateNewSession({
        agentMode: data.agentMode,
        permissionLevel: data.permissionLevel,
        model: data.model,
      })
        .then((nextCtrl) => {
          setController(nextCtrl);
          nextCtrl.appendSystemNotice(
            data.docPath
              ? t(activeLang, 'handoff.createdWithDoc', {
                  docPath: data.docPath,
                })
              : t(activeLang, 'handoff.created'),
            'muted',
            'Handoff',
          );
          nextCtrl.sendInput(data.prompt);
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          controller.appendSystemNotice(
            t(activeLang, 'handoff.error.createFailed', { error: msg }),
            'error',
            'Handoff',
          );
        });
    });
  }, [activeLang, controller, onCreateNewSession, onFlushTranscript]);

  const handleEmptyEnter = useCallback(() => {
    if (needsModelSetup && modelService) {
      handleOpenModelPanel({ wizard: true });
    }
  }, [handleOpenModelPanel, modelService, needsModelSetup]);

  const handleSubmit = useCallback(
    async (payload: TextInputSubmitPayload) => {
      const { text, pastes, media } = payload;
      clearStatusNotice();
      if (usageKeyRef.current) {
        setDismissedUsageKey(usageKeyRef.current);
      }

      if (pastes.length === 0 && media.length === 0) {
        const dispatchResult = await commands.dispatch(text, {
          session: controller,
          commands,
          workingDir: snapshot.workingDir,
          lang: activeLang,
          print: (msg, level) => controller.appendSystemNotice(msg, level),
          notify: showStatusNotice,
          requestExit: onRequestExit,
          openResumePicker: transcriptStore ? handleOpenResumePicker : undefined,
          resumeSession: onSwitchSession ? handleResumeSession : undefined,
          openModelPanel: modelService ? handleOpenModelPanel : undefined,
          openConfigPanel: handleOpenConfigPanel,
          openThemePanel: handleOpenThemePanel,
          setTheme: (themeId: ThemeId) => handleUpdateConfig({ theme: themeId }),
          getThemeId: () => cliConfig.theme,
          openTasksPanel: handleOpenTasksPanel,
          openChangesPanel: handleOpenChangesPanel,
          openTurnsPanel: handleOpenTurnsPanel,
          openRewindPanel: handleOpenRewindPanel,
          openGoalPanel: handleOpenGoalPanel,
          openQuickChatPanel: handleOpenQuickChatPanel,
          openReviewPanel: handleOpenReviewPanel,
          openMcpPanel: mcpService ? handleOpenMcpPanel : undefined,
          openSkillsPanel: skillsService ? handleOpenSkillsPanel : undefined,
          openAgentsPanel: agentsService ? handleOpenAgentsPanel : undefined,
          openCommandsPanel: commandsService
            ? handleOpenCommandsPanel
            : undefined,
          openRulesMemoryPanel: rulesMemoryService
            ? handleOpenRulesMemoryPanel
            : undefined,
          openHooksPanel: hooksService ? handleOpenHooksPanel : undefined,
          openPluginsPanel: pluginsService ? handleOpenPluginsPanel : undefined,
          openCronPanel: cronService ? handleOpenCronPanel : undefined,
          openUsagePanel: usageService ? handleOpenUsagePanel : undefined,
          openDesignPanel: designService ? handleOpenDesignPanel : undefined,
          openImportPanel: importCore ? handleOpenImportPanel : undefined,
          openBrowserPanel: browserService ? handleOpenBrowserPanel : undefined,
          setBrowserControl: browserService
            ? handleSetBrowserControl
            : undefined,
          startReview: handleStartReview,
          startHandoff: handleStartHandoff,
        });

        if (dispatchResult.status === 'executed') {
          if (dispatchResult.result?.message) {
            controller.appendSystemNotice(
              dispatchResult.result.message,
              dispatchResult.result.level,
            );
          }
          return;
        }
      }

      if (needsModelSetup) {
        if (modelService) {
          controller.appendSystemNotice(
            t(activeLang, 'app.noModelSubmitHint'),
            'warning',
            'Model',
          );
          handleOpenModelPanel({ wizard: true });
        } else {
          controller.appendSystemNotice(
            noModelWarning || t(activeLang, 'app.noModelBanner'),
            'warning',
            'Model',
          );
        }
        return;
      }

      const imageAttachments: ImageAttachmentInput[] | undefined =
        media.length > 0
          ? media.map((m) => ({
              type: 'image',
              data: m.data,
              media_type: m.mediaType,
              ...(m.path ? { path: m.path } : {}),
            }))
          : undefined;

      if (pastes.length > 0) {
        const composed = buildPasteInput(pastes, text);
        controller.sendInput(composed, text, imageAttachments);
        return;
      }

      controller.sendInput(text, text, imageAttachments);
    },
    [
      activeLang,
      agentsService,
      browserService,
      clearStatusNotice,
      commands,
      commandsService,
      controller,
      cronService,
      designService,
      showStatusNotice,
      handleOpenAgentsPanel,
      handleOpenBrowserPanel,
      handleOpenChangesPanel,
      handleOpenCommandsPanel,
      handleOpenConfigPanel,
      handleOpenThemePanel,
      handleUpdateConfig,
      cliConfig.theme,
      handleOpenCronPanel,
      handleOpenDesignPanel,
      handleOpenGoalPanel,
      handleOpenHooksPanel,
      handleOpenImportPanel,
      handleOpenMcpPanel,
      handleOpenModelPanel,
      handleOpenPluginsPanel,
      handleOpenQuickChatPanel,
      handleOpenResumePicker,
      handleOpenReviewPanel,
      handleOpenRulesMemoryPanel,
      handleOpenSkillsPanel,
      handleOpenTasksPanel,
      handleOpenTurnsPanel,
      handleOpenRewindPanel,
      handleOpenUsagePanel,
      handleResumeSession,
      handleSetBrowserControl,
      handleStartHandoff,
      handleStartReview,
      hooksService,
      importCore,
      mcpService,
      modelService,
      needsModelSetup,
      noModelWarning,
      onRequestExit,
      onSwitchSession,
      pluginsService,
      rulesMemoryService,
      skillsService,
      snapshot.workingDir,
      transcriptStore,
      usageService,
    ],
  );

  const handleCtrlC = useCallback(
    (hasDraft: boolean, clearDraft: () => void) => {
      if (snapshot.state === 'processing' || snapshot.pendingInteraction) {
        controller.interrupt();
        return;
      }
      if (hasDraft) {
        clearDraft();
        return;
      }

      onRequestExit();
    },
    [controller, onRequestExit, snapshot.pendingInteraction, snapshot.state],
  );

  const handlePermissionRespond = useCallback(
    (selected: string) => {
      const pending = snapshot.pendingInteraction;
      if (!pending || pending.kind !== 'tool_permission') return;
      controller.respondPermission(
        pending.request.toolId,
        pending.request.toolName,
        selected,
      );
    },
    [controller, snapshot.pendingInteraction],
  );

  const handlePickOptionRespond = useCallback(
    (answers: string | null) => {
      const pending = snapshot.pendingInteraction;
      if (!pending || pending.kind !== 'pick_option') return;
      controller.respondPickOption(
        pending.request.agentId,
        answers,
        pending.id,
      );
      if (answers === null) {
        showStatusNotice(
          activeLang === 'en' ? 'Form cancelled' : '已取消表单填写',
          'warning',
        );
      }
    },
    [activeLang, controller, showStatusNotice, snapshot.pendingInteraction],
  );

  const handlePlanExitRespond = useCallback(
    (selected: PlanExitOption) => {
      const pending = snapshot.pendingInteraction;
      if (!pending || pending.kind !== 'plan_exit') return;
      controller.respondPlanExit(pending.request.agentId, selected, pending.id);
    },
    [controller, snapshot.pendingInteraction],
  );

  const inputActive = !snapshot.pendingInteraction && activePanel === 'none';
  const usageRatio =
    snapshot.usage && snapshot.usage.maxTokens > 0
      ? snapshot.usage.useTokens / snapshot.usage.maxTokens
      : 0;
  const hideUsageHint =
    hasInputDraft || (usageKey !== null && dismissedUsageKey === usageKey);
  const showHighUsageHint = !hideUsageHint && usageRatio >= 0.8;
  const showHandoffHint =
    !hideUsageHint &&
    !showHighUsageHint &&
    shouldSuggestHandoff(snapshot.usage);
  const usagePct = Math.min(100, Math.round(usageRatio * 100));

  const isEmptySession =
    snapshot.committedBlocks.length === 0 && snapshot.liveBlocks.length === 0;

  const placeholderText =
    activePanel === 'resume'
      ? t(activeLang, 'app.placeholder.resume')
      : activePanel === 'model'
        ? t(activeLang, 'app.placeholder.model')
        : activePanel === 'config'
          ? t(activeLang, 'app.placeholder.config')
          : activePanel === 'theme'
            ? t(activeLang, 'app.placeholder.theme')
            : activePanel === 'tasks'
            ? t(activeLang, 'app.placeholder.tasks')
            : activePanel === 'changes'
              ? t(activeLang, 'app.placeholder.changes')
              : activePanel === 'turns'
                ? t(activeLang, 'app.placeholder.turns')
                : activePanel === 'rewind'
                  ? t(activeLang, 'app.placeholder.rewind')
                  : activePanel === 'goal'
                  ? t(activeLang, 'app.placeholder.goal')
                  : activePanel === 'quickchat'
                    ? t(activeLang, 'app.placeholder.quickchat')
                    : activePanel === 'review'
                      ? t(activeLang, 'app.placeholder.review')
                      : activePanel === 'mcp'
                        ? t(activeLang, 'app.placeholder.mcp')
                        : activePanel === 'skills'
                          ? t(activeLang, 'app.placeholder.skills')
                          : activePanel === 'agents'
                            ? t(activeLang, 'app.placeholder.agents')
                            : activePanel === 'commands'
                              ? t(activeLang, 'app.placeholder.commands')
                              : activePanel === 'rules_memory'
                                ? t(activeLang, 'app.placeholder.rulesMemory')
                                : activePanel === 'design'
                                  ? t(activeLang, 'app.placeholder.design')
                                  : activePanel === 'import'
                                    ? t(activeLang, 'app.placeholder.import')
                                    : activePanel === 'browser'
                                      ? t(activeLang, 'app.placeholder.browser')
                                      : snapshot.pendingInteraction?.kind === 'tool_permission'
                  ? t(activeLang, 'app.placeholder.permission')
                  : snapshot.pendingInteraction?.kind === 'pick_option'
                    ? t(activeLang, 'app.placeholder.pickOption')
                    : snapshot.pendingInteraction?.kind === 'plan_exit'
                      ? t(activeLang, 'app.placeholder.planExit')
                      : snapshot.state === 'processing'
                        ? ''
                        : needsModelSetup
                          ? t(activeLang, 'app.placeholder.noModel')
                          : isEmptySession
                            ? t(activeLang, 'app.placeholder.idle')
                            : '';

  return (
    <Box flexDirection="column">
      {/* Static history region: written once to terminal scrollback, never re-rendered */}
      <Static
        key={repaintGen}
        items={staticItems}
        style={{ width: terminalWidth }}
      >
        {(item) => {
          if (item.kind === 'banner') {
            return (
              <Banner
                key={item.id}
                pkgVersion={pkgVersion}
                model={snapshot.model}
                workingDir={snapshot.workingDir}
                terminalWidth={terminalWidth}
                theme={activeTheme}
                lang={activeLang}
                replayMode={replayMode}
                needsModelSetup={needsModelSetup}
                noModelWarning={noModelWarning}
              />
            );
          }

          return (
            <Box key={item.id} flexDirection="column">
              {item.item.kind === 'block' ? (
                <FeedBlockView
                  block={item.item.block}
                  registry={registry}
                  terminalWidth={terminalWidth}
                  workingDir={snapshot.workingDir}
                  theme={activeTheme}
                  lang={activeLang}
                  showThinkingText={activeShowThinkingText}
                  expanded={isFullExpanded}
                  expandLevel={effectiveExpandLevel}
                  hasToolGroups={hasToolGroups}
                  isLast={item.isLast}
                  inLastTurn={item.inLastTurn}
                  compactBottom={item.compactBottom}
                />
              ) : (
                <Box paddingRight={GUTTER_WIDTH}>
                  <GroupedToolView
                    kind={item.item.kind}
                    server={
                      item.item.kind === 'mcp_run' ? item.item.server : undefined
                    }
                    blocks={item.item.blocks}
                    registry={registry}
                    terminalWidth={Math.max(20, terminalWidth - GUTTER_WIDTH)}
                    workingDir={snapshot.workingDir}
                    theme={activeTheme}
                    lang={activeLang}
                    expandLevel={effectiveExpandLevel}
                  />
                </Box>
              )}
            </Box>
          );
        }}
      </Static>

      {/* Live region: streaming assistant output, running tools, active permission/panel */}
      <Box flexDirection="column">
        {liveItems.map((item, idx) => {
          const nextItem = liveItems[idx + 1];
          return item.kind === 'block' ? (
            <FeedBlockView
              key={item.id}
              block={item.block}
              registry={registry}
              terminalWidth={terminalWidth}
              workingDir={snapshot.workingDir}
              theme={activeTheme}
              lang={activeLang}
              showThinkingText={activeShowThinkingText}
              expanded={isFullExpanded}
              expandLevel={effectiveExpandLevel}
              hasToolGroups={hasToolGroups}
              isLast={idx === liveItems.length - 1}
              inLastTurn={true}
              compactBottom={
                item.block.kind === 'user' &&
                nextItem?.kind === 'block' &&
                nextItem.block.kind === 'file_reference'
              }
            />
          ) : (
            <Box key={item.id} paddingRight={GUTTER_WIDTH}>
              <GroupedToolView
                kind={item.kind}
                server={item.kind === 'mcp_run' ? item.server : undefined}
                blocks={item.blocks}
                registry={registry}
                terminalWidth={Math.max(20, terminalWidth - GUTTER_WIDTH)}
                workingDir={snapshot.workingDir}
                theme={activeTheme}
                lang={activeLang}
                expandLevel={effectiveExpandLevel}
              />
            </Box>
          );
        })}

        {isSpinnerVisible && (
          <ProcessingSpinner
            thinkingSentence={getLiveThinkingSentence(snapshot.liveBlocks)}
            accumulatedSeconds={spinnerAccumulatedSeconds}
            todos={snapshot.todos}
            terminalWidth={terminalWidth}
            theme={activeTheme}
          />
        )}

        {snapshot.pendingInteraction?.kind === 'tool_permission' && (
          <PermissionPrompt
            key={snapshot.pendingInteraction.id}
            request={snapshot.pendingInteraction.request}
            queueCount={snapshot.pendingQueue.length}
            registry={registry}
            terminalWidth={terminalWidth}
            workingDir={snapshot.workingDir}
            theme={activeTheme}
            lang={activeLang}
            onRespond={handlePermissionRespond}
            onInterrupt={() => controller.interrupt()}
          />
        )}

        {snapshot.pendingInteraction?.kind === 'pick_option' && (
          <PickOptionPrompt
            key={snapshot.pendingInteraction.id}
            request={snapshot.pendingInteraction.request}
            queueCount={snapshot.pendingQueue.length}
            theme={activeTheme}
            lang={activeLang}
            onRespond={handlePickOptionRespond}
            onInterrupt={() => controller.interrupt()}
          />
        )}

        {snapshot.pendingInteraction?.kind === 'plan_exit' && (
          <PlanExitPrompt
            key={snapshot.pendingInteraction.id}
            request={snapshot.pendingInteraction.request}
            queueCount={snapshot.pendingQueue.length}
            terminalWidth={terminalWidth}
            workingDir={snapshot.workingDir}
            theme={activeTheme}
            lang={activeLang}
            onRespond={handlePlanExitRespond}
            onInterrupt={() => controller.interrupt()}
          />
        )}

        {activePanel === 'resume' && (
          <ResumePanel
            entries={resumeEntries}
            currentSessionId={snapshot.sessionId}
            workingDir={snapshot.workingDir}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onSelect={(id) => {
              void handleResumeSession(id);
            }}
            onRename={handleRenameSession}
            onDelete={handleDeleteSession}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'model' && modelService && (
          <ModelPanel
            modelService={modelService}
            currentSessionModel={snapshot.model}
            initialWizard={modelWizardMode}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onSwitchSessionModel={(name) => controller.switchModel(name)}
            onModelListChanged={handleModelListChanged}
            onClose={() => {
              setModelWizardMode(false);
              setActivePanel('none');
            }}
          />
        )}

        {activePanel === 'config' && (
          <ConfigPanel
            config={cliConfig}
            theme={activeTheme}
            lang={activeLang}
            onUpdateConfig={handleUpdateConfig}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'theme' && (
          <ThemePanel
            currentThemeId={cliConfig.theme}
            theme={activeTheme}
            lang={activeLang}
            onSelectTheme={(nextThemeId) => {
              handleUpdateConfig({ theme: nextThemeId });
              showStatusNotice(
                t(activeLang, 'cmd.theme.switched', {
                  theme: t(activeLang, `theme.${nextThemeId}`),
                }),
                'success',
              );
            }}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'tasks' && (
          <TasksPanel
            controller={controller}
            snapshot={snapshot}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'changes' && (
          <ChangesPanel
            controller={controller}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'turns' && (
          <TurnsPanel
            controller={controller}
            snapshot={snapshot}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onFork={handleForkTurn}
            onBranch={handleBranchTurn}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'rewind' && (
          <RewindPanel
            controller={controller}
            snapshot={snapshot}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onRewind={handleRewindTurn}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'goal' && (
          <GoalPanel
            controller={controller}
            goal={snapshot.goal}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'quickchat' && (
          <QuickChatPanel
            controller={controller}
            quickChat={snapshot.quickChat}
            terminalWidth={terminalWidth}
            workingDir={snapshot.workingDir}
            theme={activeTheme}
            lang={activeLang}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'review' && (
          <ReviewPanel
            workingDir={snapshot.workingDir}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onSelect={(req) => {
              void handleStartReview(req);
            }}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'mcp' && mcpService && (
          <McpPanel
            mcpService={mcpService}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onRepaint={triggerRepaint}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'skills' && skillsService && (
          <SkillsPanel
            skillsService={skillsService}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onSlashSuggestionsChanged={handleRefreshSlashSuggestions}
            onRepaint={triggerRepaint}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'agents' && agentsService && (
          <AgentsPanel
            agentsService={agentsService}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onRepaint={triggerRepaint}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'commands' && commandsService && (
          <CommandsPanel
            commandsService={commandsService}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onSlashSuggestionsChanged={handleRefreshSlashSuggestions}
            onRepaint={triggerRepaint}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'rules_memory' && rulesMemoryService && (
          <RulesMemoryPanel
            service={rulesMemoryService}
            initialTab={rulesMemoryTab}
            workingDir={snapshot.workingDir}
            semaRootDir={semaRootDir}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onRepaint={triggerRepaint}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'hooks' && hooksService && (
          <HooksPanel
            hooksService={hooksService}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onRepaint={triggerRepaint}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'plugins' && pluginsService && (
          <PluginsPanel
            pluginsService={pluginsService}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onSlashSuggestionsChanged={handleRefreshSlashSuggestions}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'cron' && cronService && (
          <CronPanel
            cronService={cronService}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onRepaint={triggerRepaint}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'usage' && usageService && (
          <UsagePanel
            usageService={usageService}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'design' && designService && (
          <DesignPanel
            designService={designService}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onRepaint={triggerRepaint}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'import' && importCore && (
          <ImportPanel
            importCore={importCore}
            workingDir={snapshot.workingDir}
            semaRootDir={semaRootDir}
            terminalWidth={terminalWidth}
            theme={activeTheme}
            lang={activeLang}
            onSlashSuggestionsChanged={handleRefreshSlashSuggestions}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'browser' && browserService && (
          <BrowserPanel
            browserService={browserService}
            theme={activeTheme}
            lang={activeLang}
            onSlashSuggestionsChanged={handleRefreshSlashSuggestions}
            onClose={() => setActivePanel('none')}
          />
        )}
      </Box>

      {/* Bottom Dock: optional goal bar + design hint + high-usage hint + multiline input + compact status bar */}
      <Box flexDirection="column" marginTop={0}>
        <GoalBar
          goal={snapshot.goal}
          terminalWidth={terminalWidth}
          theme={activeTheme}
          lang={activeLang}
        />
        {snapshot.agentMode === 'Design' && (
          <Box paddingRight={1}>
            <Text color={resolveColor(activeTheme, 'accent')} wrap="truncate-end">
              {FEED_ICONS.designMode} {t(activeLang, 'app.designModeHint')}
            </Text>
          </Box>
        )}
        {showHighUsageHint && (
          <Box paddingRight={1}>
            <Text wrap="truncate-end">
              <Text
                color={resolveColor(
                  activeTheme,
                  usageRatio >= 0.9 ? 'error' : 'warning',
                )}
              >
                {STATUS_ICONS.warning}
              </Text>
              <Text color={resolveColor(activeTheme, 'muted')}>
                {' '}
                {t(activeLang, 'app.highUsageWarning', { pct: usagePct })}
              </Text>
            </Text>
          </Box>
        )}
        {showHandoffHint && (
          <Box paddingRight={1}>
            <Text wrap="truncate-end">
              <Text color={resolveColor(activeTheme, 'accent')}>
                {STATUS_ICONS.info}
              </Text>
              <Text color={resolveColor(activeTheme, 'muted')}>
                {' '}
                {t(activeLang, 'app.handoffSuggestHint', { pct: usagePct })}
              </Text>
            </Text>
          </Box>
        )}
        <TextInput
          active={inputActive}
          isProcessing={snapshot.state === 'processing'}
          placeholder={placeholderText}
          theme={activeTheme}
          lang={activeLang}
          terminalWidth={terminalWidth}
          workingDir={snapshot.workingDir}
          semaRootDir={semaRootDir}
          slashSuggestions={slashSuggestions}
          projectInputHistory={snapshot.projectInputHistory}
          inputPrediction={snapshot.inputPrediction}
          retractedDraft={snapshot.retractedDraft}
          restoredDraft={restoredDraft}
          onSubmit={(payload) => {
            void handleSubmit(payload);
          }}
          onCtrlC={handleCtrlC}
          expandLevel={effectiveExpandLevel}
          hasToolGroups={hasToolGroups}
          onToggleExpand={handleToggleExpand}
          onEmptyEnter={handleEmptyEnter}
          onEscape={() => {
            if (snapshot.state === 'processing') {
              controller.interrupt();
            }
          }}
          onOpenRewind={handleOpenRewindPanel}
          onDraftChange={handleDraftChange}
          shortcutsOpen={shortcutsOpen}
          onToggleShortcuts={() => setShortcutsOpen((prev) => !prev)}
          onCloseShortcuts={() => setShortcutsOpen(false)}
        />
        <StatusBar
          snapshot={snapshot}
          terminalWidth={terminalWidth}
          theme={activeTheme}
          lang={activeLang}
          shortcutsOpen={shortcutsOpen && activePanel === 'none'}
          hasInputDraft={hasInputDraft}
          notice={statusNotice}
        />
      </Box>
    </Box>
  );
};
