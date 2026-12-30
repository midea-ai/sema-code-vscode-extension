import type { ReviewRequest } from '../features/review/review.js';
import type { ClipboardWriteResult } from '../platform/clipboard.js';
import type { OpenExternalResult } from '../platform/openExternal.js';
import type { ThemeId } from '../render/theme.js';
import type { SessionController, SystemNoticeLevel } from '../session/types.js';

export interface CommandContext {
  readonly session: SessionController;
  readonly commands: CommandRegistry;
  readonly workingDir: string;
  readonly lang: 'zh' | 'en';
  print(message: string, level?: SystemNoticeLevel): void;
  /**
   * Shows an ephemeral notice in the status bar without writing into the
   * conversation scrollback. Cleared on new user input or after a short timeout.
   */
  notify?(message: string, level?: SystemNoticeLevel | 'success'): void;
  requestExit(): void;
  openResumePicker?(): void;
  resumeSession?(sessionId: string): Promise<void>;
  openModelPanel?(options?: { readonly wizard?: boolean }): void;
  openConfigPanel?(): void;
  openThemePanel?(): void;
  setTheme?(themeId: ThemeId): void;
  getThemeId?(): ThemeId;
  openTasksPanel?(): void;
  openChangesPanel?(): void;
  openTurnsPanel?(): void;
  openRewindPanel?(): void;
  openGoalPanel?(): void;
  openQuickChatPanel?(): void;
  openReviewPanel?(): void;
  openMcpPanel?(): void;
  openSkillsPanel?(): void;
  openAgentsPanel?(): void;
  openCommandsPanel?(): void;
  openRulesMemoryPanel?(initialTab?: 'rules' | 'memory'): void;
  openHooksPanel?(): void;
  openPluginsPanel?(): void;
  openCronPanel?(): void;
  openUsagePanel?(): void;
  openDesignPanel?(): void;
  openImportPanel?(): void;
  openBrowserPanel?(): void;
  setBrowserControl?(
    action: 'on' | 'off' | 'status',
  ): Promise<{ readonly message: string; readonly level?: SystemNoticeLevel }>;
  openExternalTarget?(target: string): Promise<OpenExternalResult>;
  startReview?(
    request: Exclude<ReviewRequest, { kind: 'invalid' }>,
  ): Promise<void>;
  startHandoff?(focus: string): void;
  writeClipboard?(text: string): Promise<ClipboardWriteResult>;
}

export interface CommandExecutionResult {
  readonly handled: boolean;
  readonly message?: string;
  readonly level?: SystemNoticeLevel;
}

export interface SlashCommand {
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly description: string;
  readonly usage?: string;
  execute(
    args: string,
    ctx: CommandContext,
  ): void | CommandExecutionResult | Promise<void | CommandExecutionResult>;
}

export interface ParsedSlashCommand {
  readonly name: string;
  readonly args: string;
  readonly raw: string;
}

export type CommandDispatchResult =
  | { readonly status: 'not_command' }
  | { readonly status: 'passthrough'; readonly parsed: ParsedSlashCommand }
  | {
      readonly status: 'executed';
      readonly command: SlashCommand;
      readonly parsed: ParsedSlashCommand;
      readonly result?: CommandExecutionResult;
    };

export interface CommandRegistry {
  register(command: SlashCommand): void;
  get(nameOrAlias: string): SlashCommand | undefined;
  list(): readonly SlashCommand[];
  parse(input: string): ParsedSlashCommand | null;
  dispatch(input: string, ctx: CommandContext): Promise<CommandDispatchResult>;
}

export function createCommandRegistry(): CommandRegistry {
  const byName = new Map<string, SlashCommand>();
  const aliasToName = new Map<string, string>();

  const normalize = (s: string) => s.trim().toLowerCase().replace(/^\/+/, '');

  const registry: CommandRegistry = {
    register(command: SlashCommand): void {
      const canonical = normalize(command.name);
      byName.set(canonical, command);
      for (const alias of command.aliases ?? []) {
        aliasToName.set(normalize(alias), canonical);
      }
    },

    get(nameOrAlias: string): SlashCommand | undefined {
      const key = normalize(nameOrAlias);
      return byName.get(key) ?? byName.get(aliasToName.get(key) ?? '');
    },

    list(): readonly SlashCommand[] {
      return [...byName.values()];
    },

    parse(input: string): ParsedSlashCommand | null {
      const trimmed = input.trim();
      if (!trimmed.startsWith('/')) return null;
      const body = trimmed.slice(1);
      if (!body || /^\s/.test(body)) return null;
      const spaceIdx = body.search(/\s/);
      const name = (spaceIdx === -1 ? body : body.slice(0, spaceIdx)).toLowerCase();
      const args = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1).trim();
      return { name, args, raw: input };
    },

    async dispatch(
      input: string,
      ctx: CommandContext,
    ): Promise<CommandDispatchResult> {
      const parsed = registry.parse(input);
      if (!parsed) return { status: 'not_command' };

      const command = registry.get(parsed.name);
      if (!command) {
        // Unknown to CLI host -> pass through to sema-core (e.g. /compact, /goal, /quickchat, custom commands)
        return { status: 'passthrough', parsed };
      }

      const result = await command.execute(parsed.args, ctx);
      if (result && result.handled === false) {
        return { status: 'passthrough', parsed };
      }
      return {
        status: 'executed',
        command,
        parsed,
        result: result ?? undefined,
      };
    },
  };

  return registry;
}
