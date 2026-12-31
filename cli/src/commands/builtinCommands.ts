import {
  normalizeAgentMode,
  normalizePermissionLevel,
} from '../config/cliConfig.js';
import { parseReviewArgs } from '../features/review/review.js';
import { t, type CliLang, type I18nKey } from '../i18n/index.js';
import {
  getLatestAssistantReply,
  writeClipboard,
} from '../platform/clipboard.js';
import { openExternal } from '../platform/openExternal.js';
import { STATUS_ICONS } from '../render/icons.js';
import { collectGeneratedImages } from '../render/imageArtifacts.js';
import { parseThemeId, THEME_IDS } from '../render/theme.js';
import { createCommandRegistry, type CommandRegistry } from './registry.js';

const CMD_DESC_KEYS: Readonly<Record<string, I18nKey>> = {
  help: 'cmd.help.desc',
  clear: 'cmd.clear.desc',
  compact: 'cmd.compact.desc',
  model: 'cmd.model.desc',
  config: 'cmd.config.desc',
  theme: 'cmd.theme.desc',
  mode: 'cmd.mode.desc',
  permission: 'cmd.permission.desc',
  resume: 'cmd.resume.desc',
  tasks: 'cmd.tasks.desc',
  changes: 'cmd.changes.desc',
  turns: 'cmd.turns.desc',
  rewind: 'cmd.rewind.desc',
  goal: 'cmd.goal.desc',
  quickchat: 'cmd.quickchat.desc',
  review: 'cmd.review.desc',
  handoff: 'cmd.handoff.desc',
  mcp: 'cmd.mcp.desc',
  skills: 'cmd.skills.desc',
  agents: 'cmd.agents.desc',
  commands: 'cmd.commands.desc',
  rules: 'cmd.rules.desc',
  memory: 'cmd.memory.desc',
  hooks: 'cmd.hooks.desc',
  plugins: 'cmd.plugins.desc',
  cron: 'cmd.cron.desc',
  usage: 'cmd.usage.desc',
  design: 'cmd.design.desc',
  import: 'cmd.import.desc',
  browser: 'cmd.browser.desc',
  open: 'cmd.open.desc',
  copy: 'cmd.copy.desc',
  exit: 'cmd.exit.desc',
};

export function createBuiltinCommandRegistry(
  initialLang: CliLang = 'zh',
): CommandRegistry {
  const registry = createCommandRegistry();

  registry.register({
    name: 'help',
    aliases: ['h', '?'],
    description: t(initialLang, 'cmd.help.desc'),
    usage: '/help',
    execute(_args, ctx) {
      const rows = ctx.commands.list().map((cmd) => {
        const descKey = CMD_DESC_KEYS[cmd.name];
        const desc = descKey ? t(ctx.lang, descKey) : cmd.description;
        return `  /${cmd.name.padEnd(12)} ${desc}`;
      });
      const text = [
        t(ctx.lang, 'cmd.help.header'),
        ...rows,
        '',
        t(ctx.lang, 'cmd.help.passthrough'),
        t(ctx.lang, 'cmd.help.shortcuts'),
      ].join('\n');
      ctx.print(text, 'info');
    },
  });

  registry.register({
    name: 'clear',
    description: t(initialLang, 'cmd.clear.desc'),
    usage: '/clear',
    execute(_args, ctx) {
      ctx.session.clearSession();
    },
  });

  registry.register({
    name: 'compact',
    description: t(initialLang, 'cmd.compact.desc'),
    usage: '/compact',
    execute() {
      // Pass through to sema-core so core runs summary/micro compact and emits
      // `compact:exec` / `compact:micro`.
      return { handled: false };
    },
  });

  registry.register({
    name: 'model',
    description: t(initialLang, 'cmd.model.desc'),
    usage: '/model [modelName]',
    async execute(args, ctx) {
      const snap = ctx.session.getSnapshot();
      if (!args) {
        if (ctx.openModelPanel) {
          ctx.openModelPanel({ wizard: snap.availableModels.length === 0 });
          return;
        }
        const list =
          snap.availableModels.length > 0
            ? snap.availableModels
                .map((m) =>
                  m === snap.model
                    ? `  * ${m} (${t(ctx.lang, 'model.tag.session')})`
                    : `    ${m}`,
                )
                .join('\n')
            : t(ctx.lang, 'cmd.model.empty');
        ctx.print(
          [
            t(ctx.lang, 'cmd.model.current', {
              model: snap.model || t(ctx.lang, 'app.noModel'),
            }),
            t(ctx.lang, 'cmd.model.available'),
            list,
            t(ctx.lang, 'cmd.model.usage'),
          ].join('\n'),
          'info',
        );
        return;
      }

      try {
        await ctx.session.switchModel(args);
        const msg = t(ctx.lang, 'cmd.model.switched', { model: args });
        if (ctx.notify) {
          ctx.notify(msg, 'success');
        } else {
          ctx.print(msg, 'muted');
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        ctx.print(t(ctx.lang, 'cmd.model.switchFailed', { error: msg }), 'error');
      }
    },
  });

  registry.register({
    name: 'config',
    aliases: ['settings'],
    description: t(initialLang, 'cmd.config.desc'),
    usage: '/config',
    execute(_args, ctx) {
      if (!ctx.openConfigPanel) {
        ctx.print(t(ctx.lang, 'cmd.config.unavailable'), 'warning');
        return;
      }
      ctx.openConfigPanel();
    },
  });

  registry.register({
    name: 'theme',
    aliases: ['themes'],
    description: t(initialLang, 'cmd.theme.desc'),
    usage: `/theme [${THEME_IDS.join('|')}]`,
    execute(args, ctx) {
      const trimmed = args.trim();
      if (!trimmed) {
        if (ctx.openThemePanel) {
          ctx.openThemePanel();
          return;
        }
        const current = ctx.getThemeId ? ctx.getThemeId() : 'default';
        ctx.print(
          t(ctx.lang, 'cmd.theme.status', {
            theme: t(ctx.lang, `theme.${current}`),
            options: THEME_IDS.join(' | '),
          }),
          'info',
        );
        return;
      }
      const next = parseThemeId(trimmed);
      if (!next) {
        ctx.print(
          t(ctx.lang, 'cmd.theme.invalid', {
            value: trimmed,
            options: THEME_IDS.join(' | '),
          }),
          'warning',
        );
        return;
      }
      if (!ctx.setTheme) {
        ctx.print(t(ctx.lang, 'cmd.theme.unavailable'), 'warning');
        return;
      }
      ctx.setTheme(next);
      const msg = t(ctx.lang, 'cmd.theme.switched', {
        theme: t(ctx.lang, `theme.${next}`),
      });
      if (ctx.notify) {
        ctx.notify(msg, 'success');
      } else {
        ctx.print(msg, 'muted');
      }
    },
  });

  registry.register({
    name: 'mode',
    description: t(initialLang, 'cmd.mode.desc'),
    usage: '/mode [Agent|Plan|Design]',
    execute(args, ctx) {
      const snap = ctx.session.getSnapshot();
      if (!args) {
        ctx.print(t(ctx.lang, 'cmd.mode.status', { mode: snap.agentMode }), 'info');
        return;
      }
      const next = normalizeAgentMode(args);
      if (!next) {
        ctx.print(t(ctx.lang, 'cmd.mode.invalid', { value: args }), 'warning');
        return;
      }
      ctx.session.setMode(next);
      const msg = t(ctx.lang, 'cmd.mode.switched', { mode: next });
      if (ctx.notify) {
        ctx.notify(msg, 'success');
      } else {
        ctx.print(msg, 'muted');
      }
    },
  });

  registry.register({
    name: 'permission',
    aliases: ['perm'],
    description: t(initialLang, 'cmd.permission.desc'),
    usage: '/permission [Ask|AutoEdit|AutoRun|Bypass]',
    execute(args, ctx) {
      const snap = ctx.session.getSnapshot();
      if (!args) {
        ctx.print(
          t(ctx.lang, 'cmd.permission.status', { level: snap.permissionLevel }),
          'info',
        );
        return;
      }
      const next = normalizePermissionLevel(args);
      if (!next) {
        ctx.print(
          t(ctx.lang, 'cmd.permission.invalid', { value: args }),
          'warning',
        );
        return;
      }
      ctx.session.setPermissionLevel(next);
      const msg = t(ctx.lang, 'cmd.permission.switched', { level: next });
      if (ctx.notify) {
        ctx.notify(msg, 'success');
      } else {
        ctx.print(msg, 'muted');
      }
    },
  });

  registry.register({
    name: 'resume',
    description: t(initialLang, 'cmd.resume.desc'),
    usage: '/resume [sessionId]',
    async execute(args, ctx) {
      const sessionId = args.trim();
      if (sessionId) {
        if (!ctx.resumeSession) {
          ctx.print(t(ctx.lang, 'cmd.resume.unavailable'), 'warning');
          return;
        }
        await ctx.resumeSession(sessionId);
        return;
      }
      if (!ctx.openResumePicker) {
        ctx.print(t(ctx.lang, 'cmd.resume.pickerUnavailable'), 'warning');
        return;
      }
      ctx.openResumePicker();
    },
  });

  registry.register({
    name: 'tasks',
    aliases: ['bg'],
    description: t(initialLang, 'cmd.tasks.desc'),
    usage: '/tasks',
    execute(_args, ctx) {
      if (!ctx.openTasksPanel) {
        ctx.print(t(ctx.lang, 'cmd.tasks.unavailable'), 'warning');
        return;
      }
      ctx.openTasksPanel();
    },
  });

  registry.register({
    name: 'changes',
    aliases: ['diff'],
    description: t(initialLang, 'cmd.changes.desc'),
    usage: '/changes',
    execute(_args, ctx) {
      if (!ctx.openChangesPanel) {
        ctx.print(t(ctx.lang, 'cmd.changes.unavailable'), 'warning');
        return;
      }
      ctx.openChangesPanel();
    },
  });

  registry.register({
    name: 'turns',
    aliases: ['fork'],
    description: t(initialLang, 'cmd.turns.desc'),
    usage: '/turns',
    execute(_args, ctx) {
      if (!ctx.openTurnsPanel) {
        ctx.print(t(ctx.lang, 'cmd.turns.unavailable'), 'warning');
        return;
      }
      ctx.openTurnsPanel();
    },
  });

  registry.register({
    name: 'rewind',
    aliases: ['undo'],
    description: t(initialLang, 'cmd.rewind.desc'),
    usage: '/rewind',
    execute(_args, ctx) {
      if (!ctx.openRewindPanel) {
        ctx.print(t(ctx.lang, 'cmd.rewind.unavailable'), 'warning');
        return;
      }
      ctx.openRewindPanel();
    },
  });

  registry.register({
    name: 'goal',
    description: t(initialLang, 'cmd.goal.desc'),
    usage: '/goal [goal description]',
    execute(args, ctx) {
      if (args.trim()) {
        // Pass through `/goal <text>` to sema-core so it sets/updates the goal and starts running
        return { handled: false };
      }
      if (!ctx.openGoalPanel) {
        ctx.print(t(ctx.lang, 'cmd.goal.unavailable'), 'warning');
        return;
      }
      ctx.openGoalPanel();
    },
  });

  registry.register({
    name: 'quickchat',
    description: t(initialLang, 'cmd.quickchat.desc'),
    usage: '/quickchat [question]',
    execute(args, ctx) {
      if (args.trim()) {
        // Pass through `/quickchat <question>` to sema-core
        return { handled: false };
      }
      if (!ctx.openQuickChatPanel) {
        ctx.print(t(ctx.lang, 'cmd.quickchat.unavailable'), 'warning');
        return;
      }
      ctx.openQuickChatPanel();
    },
  });

  registry.register({
    name: 'review',
    description: t(initialLang, 'cmd.review.desc'),
    usage: '/review [uncommitted|<commit>|<from>..<to>]',
    async execute(args, ctx) {
      const trimmed = args.trim();
      if (!trimmed) {
        if (!ctx.openReviewPanel) {
          ctx.print(t(ctx.lang, 'review.error.unavailable'), 'warning');
          return;
        }
        ctx.openReviewPanel();
        return;
      }
      const parsed = parseReviewArgs(trimmed);
      if (!parsed || parsed.kind === 'invalid') {
        ctx.print(t(ctx.lang, 'review.error.usage'), 'warning');
        return;
      }
      if (!ctx.startReview) {
        ctx.print(t(ctx.lang, 'review.error.unavailable'), 'warning');
        return;
      }
      await ctx.startReview(parsed);
    },
  });

  registry.register({
    name: 'handoff',
    description: t(initialLang, 'cmd.handoff.desc'),
    usage: '/handoff [focus]',
    execute(args, ctx) {
      if (!ctx.startHandoff) {
        ctx.print(t(ctx.lang, 'handoff.error.unavailable'), 'warning');
        return;
      }
      ctx.startHandoff(args.trim());
    },
  });

  registry.register({
    name: 'mcp',
    description: t(initialLang, 'cmd.mcp.desc'),
    usage: '/mcp',
    execute(_args, ctx) {
      if (!ctx.openMcpPanel) {
        ctx.print(t(ctx.lang, 'cmd.mcp.unavailable'), 'warning');
        return;
      }
      ctx.openMcpPanel();
    },
  });

  registry.register({
    name: 'skills',
    aliases: ['skill'],
    description: t(initialLang, 'cmd.skills.desc'),
    usage: '/skills',
    execute(_args, ctx) {
      if (!ctx.openSkillsPanel) {
        ctx.print(t(ctx.lang, 'cmd.skills.unavailable'), 'warning');
        return;
      }
      ctx.openSkillsPanel();
    },
  });

  registry.register({
    name: 'agents',
    aliases: ['agent'],
    description: t(initialLang, 'cmd.agents.desc'),
    usage: '/agents',
    execute(_args, ctx) {
      if (!ctx.openAgentsPanel) {
        ctx.print(t(ctx.lang, 'cmd.agents.unavailable'), 'warning');
        return;
      }
      ctx.openAgentsPanel();
    },
  });

  registry.register({
    name: 'commands',
    aliases: ['command'],
    description: t(initialLang, 'cmd.commands.desc'),
    usage: '/commands',
    execute(_args, ctx) {
      if (!ctx.openCommandsPanel) {
        ctx.print(t(ctx.lang, 'cmd.commands.unavailable'), 'warning');
        return;
      }
      ctx.openCommandsPanel();
    },
  });

  registry.register({
    name: 'rules',
    aliases: ['rule'],
    description: t(initialLang, 'cmd.rules.desc'),
    usage: '/rules',
    execute(_args, ctx) {
      if (!ctx.openRulesMemoryPanel) {
        ctx.print(t(ctx.lang, 'cmd.rules.unavailable'), 'warning');
        return;
      }
      ctx.openRulesMemoryPanel('rules');
    },
  });

  registry.register({
    name: 'memory',
    aliases: ['mem'],
    description: t(initialLang, 'cmd.memory.desc'),
    usage: '/memory',
    execute(_args, ctx) {
      if (!ctx.openRulesMemoryPanel) {
        ctx.print(t(ctx.lang, 'cmd.memory.unavailable'), 'warning');
        return;
      }
      ctx.openRulesMemoryPanel('memory');
    },
  });

  registry.register({
    name: 'hooks',
    aliases: ['hook'],
    description: t(initialLang, 'cmd.hooks.desc'),
    usage: '/hooks',
    execute(_args, ctx) {
      if (!ctx.openHooksPanel) {
        ctx.print(t(ctx.lang, 'cmd.hooks.unavailable'), 'warning');
        return;
      }
      ctx.openHooksPanel();
    },
  });

  registry.register({
    name: 'plugins',
    aliases: ['plugin'],
    description: t(initialLang, 'cmd.plugins.desc'),
    usage: '/plugins',
    execute(_args, ctx) {
      if (!ctx.openPluginsPanel) {
        ctx.print(t(ctx.lang, 'cmd.plugins.unavailable'), 'warning');
        return;
      }
      ctx.openPluginsPanel();
    },
  });

  registry.register({
    name: 'cron',
    aliases: ['crons'],
    description: t(initialLang, 'cmd.cron.desc'),
    usage: '/cron',
    execute(_args, ctx) {
      if (!ctx.openCronPanel) {
        ctx.print(t(ctx.lang, 'cmd.cron.unavailable'), 'warning');
        return;
      }
      ctx.openCronPanel();
    },
  });

  registry.register({
    name: 'usage',
    aliases: ['stats'],
    description: t(initialLang, 'cmd.usage.desc'),
    usage: '/usage',
    execute(_args, ctx) {
      if (!ctx.openUsagePanel) {
        ctx.print(t(ctx.lang, 'cmd.usage.unavailable'), 'warning');
        return;
      }
      ctx.openUsagePanel();
    },
  });

  registry.register({
    name: 'design',
    description: t(initialLang, 'cmd.design.desc'),
    usage: '/design',
    execute(_args, ctx) {
      if (!ctx.openDesignPanel) {
        ctx.print(t(ctx.lang, 'cmd.design.unavailable'), 'warning');
        return;
      }
      ctx.openDesignPanel();
    },
  });

  registry.register({
    name: 'import',
    description: t(initialLang, 'cmd.import.desc'),
    usage: '/import',
    execute(_args, ctx) {
      if (!ctx.openImportPanel) {
        ctx.print(t(ctx.lang, 'cmd.import.unavailable'), 'warning');
        return;
      }
      ctx.openImportPanel();
    },
  });

  registry.register({
    name: 'browser',
    description: t(initialLang, 'cmd.browser.desc'),
    usage: '/browser [on|off|status]',
    async execute(args, ctx) {
      const sub = args.trim().toLowerCase();
      if (!sub) {
        if (!ctx.openBrowserPanel) {
          ctx.print(t(ctx.lang, 'cmd.browser.unavailable'), 'warning');
          return;
        }
        ctx.openBrowserPanel();
        return;
      }
      if (sub === 'on' || sub === 'off' || sub === 'status') {
        if (!ctx.setBrowserControl) {
          ctx.print(t(ctx.lang, 'cmd.browser.unavailable'), 'warning');
          return;
        }
        try {
          const res = await ctx.setBrowserControl(sub);
          ctx.print(res.message, res.level ?? 'info');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          ctx.print(t(ctx.lang, 'browser.msg.failed', { error: msg }), 'error');
        }
        return;
      }
      ctx.print(t(ctx.lang, 'cmd.browser.invalid', { value: args }), 'warning');
    },
  });

  registry.register({
    name: 'open',
    aliases: ['preview'],
    description: t(initialLang, 'cmd.open.desc'),
    usage: '/open [list|<index>|<path>]',
    async execute(args, ctx) {
      const trimmed = args.trim();
      const snap = ctx.session.getSnapshot();
      const artifacts = collectGeneratedImages(snap);

      if (trimmed.toLowerCase() === 'list') {
        if (artifacts.length === 0) {
          ctx.print(t(ctx.lang, 'cmd.open.noArtifacts'), 'info');
          return;
        }
        const rows = artifacts.map((item, idx) => {
          const dim = item.dimensions ? ` (${item.dimensions})` : '';
          return `  ${idx + 1}. [IMG] ${item.label}${dim} — ${item.filePath}`;
        });
        ctx.print(
          [t(ctx.lang, 'cmd.open.listHeader'), ...rows].join('\n'),
          'info',
        );
        return;
      }

      let targetPath = '';
      if (!trimmed) {
        if (artifacts.length === 0) {
          ctx.print(t(ctx.lang, 'cmd.open.noArtifacts'), 'warning');
          return;
        }
        targetPath = artifacts[0].filePath;
      } else if (/^\d+$/.test(trimmed)) {
        const index = Number.parseInt(trimmed, 10) - 1;
        if (index < 0 || index >= artifacts.length) {
          ctx.print(
            t(ctx.lang, 'cmd.open.invalidIndex', {
              value: trimmed,
              count: artifacts.length,
            }),
            'warning',
          );
          return;
        }
        targetPath = artifacts[index].filePath;
      } else {
        targetPath = trimmed;
      }

      const openFn =
        ctx.openExternalTarget ??
        ((p: string) => openExternal(p, { workingDir: ctx.workingDir }));
      const res = await openFn(targetPath);
      if (!res.ok) {
        ctx.print(
          t(ctx.lang, 'cmd.open.failed', {
            path: res.target || targetPath,
            error: res.error ?? 'unknown',
          }),
          'error',
        );
        return;
      }
      ctx.print(t(ctx.lang, 'cmd.open.opened', { path: res.target }), 'info');
    },
  });

  registry.register({
    name: 'copy',
    aliases: ['cp'],
    description: t(initialLang, 'cmd.copy.desc'),
    usage: '/copy',
    async execute(_args, ctx) {
      const emitNotice = (
        msg: string,
        level: 'info' | 'success' | 'warning' | 'error',
      ) => {
        if (ctx.notify) {
          ctx.notify(msg, level);
        } else {
          ctx.print(msg, level === 'success' ? 'info' : level);
        }
      };

      const snap = ctx.session.getSnapshot();
      const reply = getLatestAssistantReply(snap);
      if (!reply) {
        emitNotice(t(ctx.lang, 'cmd.copy.noReply'), 'warning');
        return;
      }

      const writeFn = ctx.writeClipboard ?? writeClipboard;
      const res = await writeFn(reply);
      if (!res.ok) {
        emitNotice(t(ctx.lang, 'cmd.copy.failed', { error: res.error }), 'error');
        return;
      }
      emitNotice(
        `${STATUS_ICONS.success} ${t(ctx.lang, 'cmd.copy.copiedReply', {
          chars: reply.length,
        })}`,
        'success',
      );
    },
  });

  registry.register({
    name: 'exit',
    aliases: ['quit', 'q'],
    description: t(initialLang, 'cmd.exit.desc'),
    usage: '/exit',
    execute(_args, ctx) {
      ctx.requestExit();
    },
  });

  return registry;
}
