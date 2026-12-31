import React from 'react';
import { resolve } from 'node:path';
import { render } from 'ink';
import { createBuiltinCommandRegistry } from '../commands/builtinCommands.js';
import {
  extractCoreConfigPatch,
  loadCliConfig,
  normalizeAgentMode,
  normalizePermissionLevel,
  saveCliConfig,
  type CliConfig,
} from '../config/cliConfig.js';
import { CoreAdapter } from '../core/CoreAdapter.js';
import { BrowserControlManager } from '../features/browser-control/browserControlManager.js';
import { syncBuiltinSkills } from '../features/builtin-resources/syncBuiltinSkills.js';
import { recoverTranscriptSnapshot } from '../history/recovery.js';
import {
  TranscriptAutosaver,
  TranscriptStore,
} from '../history/transcriptStore.js';
import { t } from '../i18n/index.js';
import { createThemePalette } from '../render/theme.js';
import { createDefaultToolRendererRegistry } from '../render/tools/registry.js';
import type {
  AgentMode,
  PermissionLevel,
  SessionController,
} from '../session/types.js';
import { App } from '../tui/App.js';
import { loadReplayFixture, ReplaySessionController } from './replay.js';

export interface StartCliOptions {
  readonly pkgName: string;
  readonly pkgVersion: string;
  readonly cwd: string;
  readonly model?: string;
  readonly mode?: string;
  readonly permission?: string;
  readonly resume?: string | boolean;
  readonly continue?: boolean;
  readonly replay?: string;
  readonly replayDelay?: boolean;
}

export async function startCliApp(options: StartCliOptions): Promise<void> {
  const workingDir = resolve(options.cwd);
  const semaRootDir = CoreAdapter.getSemaRootDir();
  let cliConfig = loadCliConfig(semaRootDir);

  const permissionLevel =
    normalizePermissionLevel(options.permission) ??
    cliConfig.defaultPermissionLevel;
  const agentMode =
    normalizeAgentMode(options.mode) ?? cliConfig.defaultAgentMode;

  if (options.permission && !normalizePermissionLevel(options.permission)) {
    console.error(
      `Invalid --permission "${options.permission}". Valid values: Ask, AutoEdit, AutoRun, Bypass.`,
    );
    process.exit(1);
  }
  if (options.mode && !normalizeAgentMode(options.mode)) {
    console.error(
      `Invalid --mode "${options.mode}". Valid values: Agent, Plan, Design.`,
    );
    process.exit(1);
  }

  const commands = createBuiltinCommandRegistry(cliConfig.lang);
  const registry = createDefaultToolRendererRegistry();
  const theme = createThemePalette(cliConfig.theme);
  const transcriptStore = new TranscriptStore(semaRootDir);

  let coreAdapter: CoreAdapter | null = null;
  let activeController: SessionController;
  let activeAutosaver: TranscriptAutosaver | null = null;
  let noModelWarning: string | undefined;
  let extraSlashSuggestions: import('../input/completions.js').SlashSuggestion[] =
    [];

  let initialResumeOpen = false;
  let startupSessionId: string | undefined;
  let startupNotice: string | undefined;

  if (!options.replay) {
    if (options.continue) {
      const latest = transcriptStore.getLatestEntry(workingDir);
      if (latest) {
        startupSessionId = latest.sessionId;
      } else {
        startupNotice = t(cliConfig.lang, 'bootstrap.noHistoryFound');
      }
    } else if (typeof options.resume === 'string' && options.resume.trim()) {
      startupSessionId = options.resume.trim();
    } else if (options.resume === true) {
      initialResumeOpen = true;
    }
  }

  const attachAutosaver = (ctrl: SessionController): void => {
    if (activeAutosaver) {
      activeAutosaver.dispose();
      activeAutosaver = null;
    }
    if (!options.replay) {
      activeAutosaver = new TranscriptAutosaver(transcriptStore, ctrl);
    }
  };

  const openSession = async (
    targetSessionId?: string,
  ): Promise<SessionController> => {
    if (options.replay) {
      if (targetSessionId) {
        const record = transcriptStore.loadTranscript(targetSessionId);
        if (!record) {
          throw new Error(
            t(cliConfig.lang, 'bootstrap.transcriptNotFound', {
              sessionId: targetSessionId,
            }),
          );
        }
        if (resolve(record.workingDir) !== workingDir) {
          throw new Error(
            t(cliConfig.lang, 'bootstrap.sessionWrongDir', {
              sessionId: targetSessionId,
              workingDir: record.workingDir,
            }),
          );
        }
        const recovered = recoverTranscriptSnapshot(record, {
          lang: cliConfig.lang,
        });
        return new ReplaySessionController([], {
          sessionId: record.sessionId,
          workingDir,
          permissionLevel,
          agentMode,
          model: options.model,
          hydratedSnapshot: recovered.snapshot,
        });
      }
      const steps = loadReplayFixture(resolve(options.replay));
      return new ReplaySessionController(steps, {
        workingDir,
        permissionLevel,
        agentMode,
        model: options.model,
        instant: !options.replayDelay,
      });
    }

    if (!coreAdapter) {
      throw new Error('CoreAdapter is not initialized');
    }

    if (!targetSessionId) {
      return coreAdapter.createSessionController({
        permissionLevel,
        agentMode,
        model: options.model,
      });
    }

    const record = transcriptStore.loadTranscript(targetSessionId);
    if (record) {
      if (resolve(record.workingDir) !== workingDir) {
        throw new Error(
          t(cliConfig.lang, 'bootstrap.sessionWrongDir', {
            sessionId: targetSessionId,
            workingDir: record.workingDir,
          }),
        );
      }
      const recovered = recoverTranscriptSnapshot(record, {
        lang: cliConfig.lang,
      });
      const ctrl = await coreAdapter.createSessionController({
        sessionId: targetSessionId,
        permissionLevel,
        agentMode,
        model: options.model,
        hydratedSnapshot: recovered.snapshot,
      });
      if (recovered.recoveredFromCrash) {
        transcriptStore.saveSnapshot(ctrl.getSnapshot(), { force: true });
      }
      return ctrl;
    }

    // Smooth fallback: no local CLI transcript, attempt to restore sema-core context directly.
    const ctrl = await coreAdapter.createSessionController({
      sessionId: targetSessionId,
      permissionLevel,
      agentMode,
      model: options.model,
    });
    ctrl.appendSystemNotice(
      t(cliConfig.lang, 'bootstrap.restoredFromCore', {
        sessionId: targetSessionId,
      }),
      'muted',
    );
    return ctrl;
  };

  if (!options.replay) {
    try {
      syncBuiltinSkills({
        semaRootDir,
        pkgVersion: options.pkgVersion,
      });
      cliConfig = loadCliConfig(semaRootDir);
    } catch {
      // Never block CLI startup if builtin skill sync encounters a filesystem issue
    }

    coreAdapter = new CoreAdapter({
      workingDir,
      lang: cliConfig.lang,
      thinking: cliConfig.thinking,
      coreConfig: extractCoreConfigPatch(cliConfig),
      logLevel: 'error',
    });

    const modelData = await coreAdapter.getModelData();
    if (!options.model && modelData.modelList.length === 0) {
      noModelWarning = t(cliConfig.lang, 'app.noModelBanner');
    }

    extraSlashSuggestions = await coreAdapter.getSlashSuggestions();
  }

  activeController = await openSession(startupSessionId);
  if (startupNotice) {
    activeController.appendSystemNotice(startupNotice, 'muted');
  }
  attachAutosaver(activeController);

  const handleUpdateConfig = (patch: Partial<CliConfig>): CliConfig => {
    cliConfig = saveCliConfig(semaRootDir, patch);
    if (coreAdapter) {
      const corePatch = extractCoreConfigPatch(patch);
      if (Object.keys(corePatch).length > 0) {
        coreAdapter.updateCoreConfig(corePatch);
      }
    }
    return cliConfig;
  };

  const switchSession = async (
    targetSessionId: string,
  ): Promise<SessionController> => {
    activeAutosaver?.flush();
    const nextController = await openSession(targetSessionId);

    const previousController = activeController;
    activeController = nextController;
    attachAutosaver(nextController);

    try {
      previousController.dispose();
    } catch {
      // Ignore dispose errors on previous controller
    }
    return nextController;
  };

  const createNewSession = async (opts?: {
    readonly agentMode?: AgentMode;
    readonly permissionLevel?: PermissionLevel;
    readonly model?: string;
  }): Promise<SessionController> => {
    activeAutosaver?.flush();
    if (!coreAdapter) {
      throw new Error('CoreAdapter is not initialized');
    }
    const nextController = await coreAdapter.createSessionController({
      permissionLevel: opts?.permissionLevel ?? permissionLevel,
      agentMode: opts?.agentMode ?? agentMode,
      model: opts?.model || options.model,
    });

    const previousController = activeController;
    activeController = nextController;
    attachAutosaver(nextController);

    try {
      previousController.dispose();
    } catch {
      // Ignore dispose errors on previous controller
    }
    return nextController;
  };

  const deleteSession = (targetSessionId: string): void => {
    const entry = transcriptStore
      .readIndex()
      .find((e) => e.sessionId === targetSessionId);
    transcriptStore.deleteSession(targetSessionId);
    if (coreAdapter) {
      coreAdapter.deleteSessionHistory(targetSessionId, entry?.workingDir);
    }
  };

  let exiting = false;
  let inkInstance: ReturnType<typeof render> | null = null;

  const shutdown = async () => {
    if (exiting) return;
    exiting = true;
    try {
      inkInstance?.unmount();
    } catch {
      // Ignore unmount errors during shutdown
    }
    try {
      activeAutosaver?.dispose();
      activeAutosaver = null;
    } catch {
      // Ignore autosaver flush errors during shutdown
    }
    try {
      activeController.dispose();
    } catch {
      // Ignore controller dispose errors
    }
    if (coreAdapter) {
      try {
        await coreAdapter.dispose();
      } catch {
        // Ignore core dispose errors
      }
    }
    process.exit(0);
  };

  const onSignal = () => {
    void shutdown();
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGHUP', onSignal);

  const clearTerminalForRepaint = () => {
    try {
      inkInstance?.clear();
    } catch {
      // Ignore if not yet mounted
    }
    if (process.stdout.isTTY) {
      // Clear visible screen + scrollback ghost artifacts and home cursor
      process.stdout.write('\x1b[2J\x1b[3J\x1b[H');
    }
  };

  if (
    !options.replayDelay &&
    activeController instanceof ReplaySessionController
  ) {
    activeController.start();
  }

  inkInstance = render(
    React.createElement(App, {
      pkgName: options.pkgName,
      pkgVersion: options.pkgVersion,
      controller: activeController,
      commands,
      registry,
      theme,
      lang: cliConfig.lang,
      showThinkingText: cliConfig.showThinkingText,
      initialConfig: cliConfig,
      semaRootDir,
      transcriptStore,
      modelService: coreAdapter ?? undefined,
      mcpService: coreAdapter ?? undefined,
      skillsService: coreAdapter ?? undefined,
      agentsService: coreAdapter ?? undefined,
      commandsService: coreAdapter ?? undefined,
      rulesMemoryService: coreAdapter ?? undefined,
      hooksService: coreAdapter ?? undefined,
      pluginsService: coreAdapter ?? undefined,
      cronService: coreAdapter ?? undefined,
      usageService: coreAdapter ?? undefined,
      designService: coreAdapter ?? undefined,
      importCore: coreAdapter ?? undefined,
      browserService: coreAdapter
        ? new BrowserControlManager({
            semaRootDir,
            mcpService: coreAdapter,
            skillsService: coreAdapter,
          })
        : undefined,
      initialResumeOpen,
      extraSlashSuggestions,
      onRefreshSlashSuggestions: coreAdapter
        ? () => coreAdapter!.getSlashSuggestions(true)
        : undefined,
      replayMode: Boolean(options.replay),
      noModelWarning,
      onUpdateConfig: handleUpdateConfig,
      onSwitchSession: switchSession,
      onCreateNewSession: coreAdapter ? createNewSession : undefined,
      onDeleteSession: deleteSession,
      onFlushTranscript: () => activeAutosaver?.flush(),
      onClearScreen: clearTerminalForRepaint,
      onRequestExit: () => {
        void shutdown();
      },
    }),
    { exitOnCtrlC: false },
  );

  if (
    options.replayDelay &&
    activeController instanceof ReplaySessionController
  ) {
    activeController.start();
  }

  await inkInstance.waitUntilExit();
  process.off('SIGTERM', onSignal);
  process.off('SIGHUP', onSignal);
  await shutdown();
}
