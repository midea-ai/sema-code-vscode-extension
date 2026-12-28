import { resolve } from 'node:path';
import {
  buildLanguageChangePatch,
  DEFAULT_CLI_CONFIG,
  getCliConfigPath,
  loadCliConfig,
  normalizeAgentMode,
  normalizePermissionLevel,
  saveCliConfig,
  VALID_AGENT_MODES,
  VALID_PERMISSION_LEVELS,
  type CliConfig,
} from '../config/cliConfig.js';
import { CoreAdapter } from '../core/CoreAdapter.js';
import { BrowserControlManager } from '../features/browser-control/browserControlManager.js';
import type { BrowserControlStatus } from '../features/browser-control/types.js';
import type {
  CliMcpServerInfo,
  McpManagementService,
} from '../features/mcp/types.js';
import type {
  CliModelData,
  ModelManagementService,
} from '../features/model/types.js';
import type {
  CliSkillInfo,
  SkillsManagementService,
} from '../features/skills/types.js';
import type {
  CliUsageModelRow,
  CliUsageSkillRow,
  CliUsageStatsData,
  CliUsageTokens,
  CliUsageToolRow,
  UsageStatsService,
} from '../features/usage/types.js';
import {
  formatUsageCount,
  formatUsageTokens,
  summarizeUsageRange,
  tokenTotal,
} from '../features/usage/usage.js';
import { TranscriptStore } from '../history/transcriptStore.js';
import { THEME_IDS, type ThemeId } from '../render/theme.js';
import { sanitizeText, sanitizeValue } from './sanitize.js';

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

export interface SubcommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface SubcommandCoreClient
  extends Pick<ModelManagementService, 'getModelData' | 'switchModel' | 'applyTaskModel'>,
    Pick<
      McpManagementService,
      'getMCPServerInfo' | 'addMCPServer' | 'enableMCPServer' | 'disableMCPServer' | 'removeMCPServer'
    >,
    Pick<
      SkillsManagementService,
      'getSkillsInfo' | 'enableSkill' | 'disableSkill' | 'removeSkill'
    >,
    Pick<UsageStatsService, 'getUsageStats'> {
  deleteSessionHistory(sessionId: string, projectPath?: string): void;
  dispose(): Promise<void>;
}

export interface SubcommandContext {
  readonly cwd: string;
  readonly json?: boolean;
  readonly semaRootDir?: string;
  readonly resourcesDir?: string;
  readonly coreAdapter?: SubcommandCoreClient;
}

const READONLY_CONFIG_KEYS = new Set<string>([
  'builtinResourcesVersion',
  'handledDefaultSkills',
]);

const BOOLEAN_CONFIG_KEYS = new Set<string>([
  'showThinkingText',
  'notifyOnComplete',
  'enableBrowserControl',
  'stream',
  'thinking',
  'skipFileEditPermission',
  'skipShellExecPermission',
  'skipSkillPermission',
  'skipMCPToolPermission',
  'skipFetchUrlPermission',
  'skipExternalFileReadPermission',
  'enableInputPrediction',
  'enableToolSearch',
  'disableBackgroundTasks',
  'disableLLMLog',
  'disableEventLog',
]);

function okResult(
  json: boolean,
  data: Record<string, unknown>,
  text: string,
): SubcommandResult {
  const sanitized = sanitizeValue({ ok: true, ...data });
  return {
    exitCode: EXIT_OK,
    stdout: json ? JSON.stringify(sanitized, null, 2) : sanitizeText(text),
    stderr: '',
  };
}

function errResult(
  json: boolean,
  exitCode: number,
  message: string,
  extra?: Record<string, unknown>,
): SubcommandResult {
  const cleanMsg = sanitizeText(message);
  if (json) {
    return {
      exitCode,
      stdout: JSON.stringify(
        sanitizeValue({ ok: false, error: cleanMsg, ...(extra ?? {}) }),
        null,
        2,
      ),
      stderr: '',
    };
  }
  return {
    exitCode,
    stdout: '',
    stderr: `Error: ${cleanMsg}`,
  };
}

function resolveSemaRoot(ctx: SubcommandContext): string {
  return ctx.semaRootDir ?? CoreAdapter.getSemaRootDir();
}

async function withCore<T>(
  ctx: SubcommandContext,
  fn: (core: SubcommandCoreClient, semaRootDir: string) => Promise<T>,
): Promise<T> {
  const semaRootDir = resolveSemaRoot(ctx);
  if (ctx.coreAdapter) {
    return fn(ctx.coreAdapter, semaRootDir);
  }
  const cliConfig = loadCliConfig(semaRootDir);
  const core = new CoreAdapter({
    workingDir: resolve(ctx.cwd),
    lang: cliConfig.lang,
    logLevel: 'none',
  });
  try {
    return await fn(core, semaRootDir);
  } finally {
    await core.dispose();
  }
}

function parseBooleanInput(raw: string): boolean | null {
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === '1' || lower === 'yes' || lower === 'on') {
    return true;
  }
  if (lower === 'false' || lower === '0' || lower === 'no' || lower === 'off') {
    return false;
  }
  return null;
}

function formatConfigValue(value: unknown): string {
  if (Array.isArray(value)) {
    return JSON.stringify(value);
  }
  return String(value);
}

// ============================================================================
// 1. config [list|get <key>|set <key> <val>|path]
// ============================================================================

export function runConfigSubcommand(
  args: readonly string[],
  ctx: SubcommandContext,
): SubcommandResult {
  const json = Boolean(ctx.json);
  const semaRootDir = resolveSemaRoot(ctx);
  const configPath = getCliConfigPath(semaRootDir);
  const action = (args[0] ?? 'list').toLowerCase();

  if (action === 'path') {
    return okResult(json, { path: configPath }, configPath);
  }

  if (action === 'list') {
    const config = loadCliConfig(semaRootDir);
    const lines = Object.entries(config).map(
      ([k, v]) => `${k} = ${formatConfigValue(v)}`,
    );
    return okResult(json, { path: configPath, config }, lines.join('\n'));
  }

  const allKeys = Object.keys(DEFAULT_CLI_CONFIG) as (keyof CliConfig)[];

  if (action === 'get') {
    const key = args[1];
    if (!key) {
      return errResult(json, EXIT_USAGE, 'Usage: sema-code config get <key>');
    }
    if (!allKeys.includes(key as keyof CliConfig)) {
      return errResult(
        json,
        EXIT_USAGE,
        `Unknown config key "${key}". Valid keys: ${allKeys.join(', ')}`,
      );
    }
    const config = loadCliConfig(semaRootDir);
    const value = config[key as keyof CliConfig];
    return okResult(json, { key, value }, formatConfigValue(value));
  }

  if (action === 'set') {
    const key = args[1];
    const rawVal = args[2];
    if (!key || rawVal === undefined) {
      return errResult(
        json,
        EXIT_USAGE,
        'Usage: sema-code config set <key> <value>',
      );
    }
    if (!allKeys.includes(key as keyof CliConfig)) {
      return errResult(
        json,
        EXIT_USAGE,
        `Unknown config key "${key}". Valid keys: ${allKeys.join(', ')}`,
      );
    }
    if (READONLY_CONFIG_KEYS.has(key)) {
      return errResult(
        json,
        EXIT_USAGE,
        `Config key "${key}" is managed internally and cannot be set manually.`,
      );
    }

    const current = loadCliConfig(semaRootDir);
    let patch: Partial<CliConfig>;

    if (BOOLEAN_CONFIG_KEYS.has(key)) {
      const parsed = parseBooleanInput(rawVal);
      if (parsed === null) {
        return errResult(
          json,
          EXIT_USAGE,
          `Invalid boolean value "${rawVal}" for "${key}". Use true or false.`,
        );
      }
      patch = { [key]: parsed } as Partial<CliConfig>;
    } else if (key === 'defaultPermissionLevel') {
      const normalized = normalizePermissionLevel(rawVal);
      if (!normalized) {
        return errResult(
          json,
          EXIT_USAGE,
          `Invalid permission level "${rawVal}". Valid values: ${VALID_PERMISSION_LEVELS.join(', ')}`,
        );
      }
      patch = { defaultPermissionLevel: normalized };
    } else if (key === 'defaultAgentMode') {
      const normalized = normalizeAgentMode(rawVal);
      if (!normalized) {
        return errResult(
          json,
          EXIT_USAGE,
          `Invalid agent mode "${rawVal}". Valid values: ${VALID_AGENT_MODES.join(', ')}`,
        );
      }
      patch = { defaultAgentMode: normalized };
    } else if (key === 'lang') {
      const lower = rawVal.trim().toLowerCase();
      if (lower !== 'zh' && lower !== 'en') {
        return errResult(
          json,
          EXIT_USAGE,
          `Invalid language "${rawVal}". Valid values: zh, en`,
        );
      }
      patch = buildLanguageChangePatch(current, lower);
    } else if (key === 'theme') {
      const lower = rawVal.trim().toLowerCase();
      if (!THEME_IDS.includes(lower as ThemeId)) {
        return errResult(
          json,
          EXIT_USAGE,
          `Invalid theme "${rawVal}". Valid values: ${THEME_IDS.join(', ')}`,
        );
      }
      patch = { theme: lower as ThemeId };
    } else if (key === 'customRules') {
      patch = { customRules: rawVal };
    } else {
      return errResult(json, EXIT_USAGE, `Unsupported config key "${key}".`);
    }

    const updated = saveCliConfig(semaRootDir, patch);
    const nextValue = updated[key as keyof CliConfig];
    return okResult(
      json,
      { key, value: nextValue, path: configPath, config: updated },
      `Updated ${key} = ${formatConfigValue(nextValue)}`,
    );
  }

  return errResult(
    json,
    EXIT_USAGE,
    `Unknown config action "${action}". Use: list | get <key> | set <key> <val> | path`,
  );
}

// ============================================================================
// 2. model [list|use <name>]
// ============================================================================

function formatModelListText(data: CliModelData): string {
  if (data.modelList.length === 0) {
    return 'No models configured. Run interactive `sema-code` and `/model` to add one.';
  }
  const main = data.taskConfig.main || data.modelName;
  const quick = data.taskConfig.quick;
  const image = data.taskConfig.image;
  return data.modelList
    .map((name) => {
      const tags: string[] = [];
      if (name === main) tags.push('main');
      if (name === quick) tags.push('quick');
      if (name === image) tags.push('image');
      const marker = name === main ? '*' : ' ';
      return `${marker} ${name}${tags.length > 0 ? `  [${tags.join(', ')}]` : ''}`;
    })
    .join('\n');
}

export async function runModelSubcommand(
  args: readonly string[],
  ctx: SubcommandContext,
): Promise<SubcommandResult> {
  const json = Boolean(ctx.json);
  const action = (args[0] ?? 'list').toLowerCase();

  if (action !== 'list' && action !== 'use') {
    return errResult(
      json,
      EXIT_USAGE,
      `Unknown model action "${action}". Use: list | use <name>`,
    );
  }

  if (action === 'use' && !args[1]) {
    return errResult(json, EXIT_USAGE, 'Usage: sema-code model use <name>');
  }

  try {
    return await withCore(ctx, async (core) => {
      if (action === 'list') {
        const data = await core.getModelData();
        return okResult(
          json,
          {
            main: data.taskConfig.main || data.modelName || null,
            quick: data.taskConfig.quick || null,
            image: data.taskConfig.image || null,
            models: [...data.modelList],
          },
          formatModelListText(data),
        );
      }

      const target = args[1]!;
      const current = await core.getModelData();
      if (!current.modelList.includes(target)) {
        return errResult(
          json,
          EXIT_ERROR,
          `Model "${target}" not found. Available: ${current.modelList.length > 0 ? current.modelList.join(', ') : '(none)'}`,
        );
      }

      let updated = await core.switchModel(target);
      if ((updated.taskConfig.main || updated.modelName) !== target) {
        updated = await core.applyTaskModel({
          main: target,
          quick: updated.taskConfig.quick || target,
        });
      }

      return okResult(
        json,
        {
          main: updated.taskConfig.main || updated.modelName || target,
          quick: updated.taskConfig.quick || null,
          models: [...updated.modelList],
        },
        `Switched main model to ${target}`,
      );
    });
  } catch (err) {
    return errResult(
      json,
      EXIT_ERROR,
      err instanceof Error ? err.message : String(err),
    );
  }
}

// ============================================================================
// 3. mcp [list|enable <name>|disable <name>|remove <name>]
// ============================================================================

function formatMcpListText(servers: readonly CliMcpServerInfo[]): string {
  if (servers.length === 0) {
    return 'No MCP servers configured.';
  }
  return servers
    .map((s) => {
      const enabledLabel = s.status !== false ? 'enabled' : 'disabled';
      const scope = s.scope ?? s.config.scope ?? 'user';
      const errSuffix = s.error ? `  error: ${sanitizeText(s.error)}` : '';
      return `${s.config.name}  [${s.config.transport}]  (${scope}, ${enabledLabel}, ${s.connectStatus}, ${s.tools.length} tools)${errSuffix}`;
    })
    .join('\n');
}

export async function runMcpSubcommand(
  args: readonly string[],
  ctx: SubcommandContext,
): Promise<SubcommandResult> {
  const json = Boolean(ctx.json);
  const action = (args[0] ?? 'list').toLowerCase();

  if (
    action !== 'list' &&
    action !== 'enable' &&
    action !== 'disable' &&
    action !== 'remove'
  ) {
    return errResult(
      json,
      EXIT_USAGE,
      `Unknown mcp action "${action}". Use: list | enable <name> | disable <name> | remove <name>`,
    );
  }

  const name = args[1];
  if (action !== 'list' && !name) {
    return errResult(json, EXIT_USAGE, `Usage: sema-code mcp ${action} <name>`);
  }

  try {
    return await withCore(ctx, async (core) => {
      if (action === 'list') {
        const servers = await core.getMCPServerInfo();
        return okResult(
          json,
          { count: servers.length, servers },
          formatMcpListText(servers),
        );
      }

      const existing = await core.getMCPServerInfo();
      if (!existing.some((s) => s.config.name === name)) {
        return errResult(
          json,
          EXIT_ERROR,
          `MCP server "${name}" not found.`,
        );
      }

      let updated: readonly CliMcpServerInfo[];
      if (action === 'enable') {
        updated = await core.enableMCPServer(name!);
      } else if (action === 'disable') {
        updated = await core.disableMCPServer(name!);
      } else {
        updated = await core.removeMCPServer(name!);
      }

      return okResult(
        json,
        { action, name, count: updated.length, servers: updated },
        `MCP server "${name}" ${action === 'remove' ? 'removed' : `${action}d`}.`,
      );
    });
  } catch (err) {
    return errResult(
      json,
      EXIT_ERROR,
      err instanceof Error ? err.message : String(err),
    );
  }
}

// ============================================================================
// 4. skill [list|enable <name>|disable <name>|remove <name>]
// ============================================================================

function formatSkillListText(skills: readonly CliSkillInfo[]): string {
  if (skills.length === 0) {
    return 'No skills found.';
  }
  return skills
    .map((s) => {
      const enabledLabel = s.status !== false ? 'enabled' : 'disabled';
      const desc = s.description ? ` — ${s.description}` : '';
      return `${s.name}  (${s.locate}, ${enabledLabel})${desc}`;
    })
    .join('\n');
}

export async function runSkillSubcommand(
  args: readonly string[],
  ctx: SubcommandContext,
): Promise<SubcommandResult> {
  const json = Boolean(ctx.json);
  const action = (args[0] ?? 'list').toLowerCase();

  if (
    action !== 'list' &&
    action !== 'enable' &&
    action !== 'disable' &&
    action !== 'remove'
  ) {
    return errResult(
      json,
      EXIT_USAGE,
      `Unknown skill action "${action}". Use: list | enable <name> | disable <name> | remove <name>`,
    );
  }

  const name = args[1];
  if (action !== 'list' && !name) {
    return errResult(
      json,
      EXIT_USAGE,
      `Usage: sema-code skill ${action} <name>`,
    );
  }

  try {
    return await withCore(ctx, async (core) => {
      if (action === 'list') {
        const skills = await core.getSkillsInfo(true);
        return okResult(
          json,
          { count: skills.length, skills },
          formatSkillListText(skills),
        );
      }

      const existing = await core.getSkillsInfo(true);
      if (!existing.some((s) => s.name === name)) {
        return errResult(json, EXIT_ERROR, `Skill "${name}" not found.`);
      }

      let updated: readonly CliSkillInfo[];
      if (action === 'enable') {
        updated = await core.enableSkill(name!);
      } else if (action === 'disable') {
        updated = await core.disableSkill(name!);
      } else {
        updated = await core.removeSkill(name!);
      }

      return okResult(
        json,
        { action, name, count: updated.length, skills: updated },
        `Skill "${name}" ${action === 'remove' ? 'removed' : `${action}d`}.`,
      );
    });
  } catch (err) {
    return errResult(
      json,
      EXIT_ERROR,
      err instanceof Error ? err.message : String(err),
    );
  }
}

// ============================================================================
// 5. history [list|delete <sessionId>]
// ============================================================================

export interface HistorySubcommandOptions {
  readonly filterCwd?: string;
  readonly limit?: number;
}

export async function runHistorySubcommand(
  args: readonly string[],
  ctx: SubcommandContext,
  options: HistorySubcommandOptions = {},
): Promise<SubcommandResult> {
  const json = Boolean(ctx.json);
  const semaRootDir = resolveSemaRoot(ctx);
  const store = new TranscriptStore(semaRootDir);
  const action = (args[0] ?? 'list').toLowerCase();

  if (action === 'list') {
    const entries = store.listEntries({
      ...(options.filterCwd ? { workingDir: resolve(options.filterCwd) } : {}),
      ...(options.limit && options.limit > 0 ? { limit: options.limit } : {}),
    });
    const text =
      entries.length === 0
        ? 'No session history found.'
        : entries
            .map((e) => {
              const ts = new Date(e.updatedAt).toISOString();
              return `${e.sessionId}  [${e.turnCount} turns]  ${ts}  ${e.title || '(untitled)'}  (${e.workingDir})`;
            })
            .join('\n');
    return okResult(json, { count: entries.length, entries }, text);
  }

  if (action === 'delete') {
    const sessionId = args[1];
    if (!sessionId) {
      return errResult(
        json,
        EXIT_USAGE,
        'Usage: sema-code history delete <sessionId>',
      );
    }
    const existing = store.readIndex().find((e) => e.sessionId === sessionId);
    const deleted = store.deleteSession(sessionId);
    if (!deleted) {
      return errResult(
        json,
        EXIT_ERROR,
        `Session "${sessionId}" not found in local history.`,
      );
    }

    try {
      await withCore(ctx, async (core) => {
        core.deleteSessionHistory(sessionId, existing?.workingDir);
      });
    } catch {
      // Local transcript already removed; ignore core history cleanup failure
    }

    return okResult(
      json,
      { deleted: true, sessionId },
      `Deleted session "${sessionId}".`,
    );
  }

  return errResult(
    json,
    EXIT_USAGE,
    `Unknown history action "${action}". Use: list | delete <sessionId>`,
  );
}

// ============================================================================
// 6. usage [--days 7|30|all]
// ============================================================================

export type UsageDaysOption = '7' | '30' | 'all';

function summarizeAllUsage(data: CliUsageStatsData): {
  readonly range: 'all';
  readonly recordedDays: number;
  readonly requests: number;
  readonly sessions: number;
  readonly tokens: CliUsageTokens;
  readonly totalTokens: number;
  readonly models: readonly CliUsageModelRow[];
  readonly tools: readonly CliUsageToolRow[];
  readonly skills: readonly CliUsageSkillRow[];
} {
  const models = new Map<
    string,
    { requests: number; hitKnown: boolean; hit: number; miss: number; output: number }
  >();
  const tools = new Map<string, { calls: number; errors: number }>();
  const skills = new Map<string, { calls: number; lastAt: number }>();
  const sessions = new Set<string>();
  let hit = 0;
  let miss = 0;
  let output = 0;
  let requests = 0;
  const dayEntries = Object.values(data.days);

  for (const day of dayEntries) {
    requests += day.requests;
    hit += day.tokens.hit;
    miss += day.tokens.miss;
    output += day.tokens.output;
    for (const s of day.sessions) sessions.add(s);

    for (const [name, m] of Object.entries(day.models)) {
      const cur = models.get(name) ?? {
        requests: 0,
        hitKnown: false,
        hit: 0,
        miss: 0,
        output: 0,
      };
      cur.requests += m.requests;
      cur.hitKnown = cur.hitKnown || m.hitKnown;
      cur.hit += m.tokens.hit;
      cur.miss += m.tokens.miss;
      cur.output += m.tokens.output;
      models.set(name, cur);
    }

    for (const [name, st] of Object.entries(day.tools)) {
      const cur = tools.get(name) ?? { calls: 0, errors: 0 };
      cur.calls += st.calls;
      cur.errors += st.errors;
      tools.set(name, cur);
    }

    for (const [name, sk] of Object.entries(day.skills)) {
      const cur = skills.get(name) ?? { calls: 0, lastAt: 0 };
      cur.calls += sk.calls;
      cur.lastAt = Math.max(cur.lastAt, sk.lastAt);
      skills.set(name, cur);
    }
  }

  const hasDays = dayEntries.length > 0;
  const tokens: CliUsageTokens = hasDays
    ? { hit, miss, output }
    : { ...data.totals.tokens };

  return {
    range: 'all',
    recordedDays: hasDays ? dayEntries.length : data.totals.days,
    requests: hasDays ? requests : data.totals.requests,
    sessions: hasDays ? sessions.size : data.totals.sessions,
    tokens,
    totalTokens: tokenTotal(tokens),
    models: [...models.entries()]
      .map(([name, m]) => {
        const t: CliUsageTokens = { hit: m.hit, miss: m.miss, output: m.output };
        return {
          name,
          requests: m.requests,
          hitKnown: m.hitKnown,
          tokens: t,
          total: tokenTotal(t),
        };
      })
      .sort((a, b) => b.total - a.total),
    tools: [...tools.entries()]
      .map(([name, st]) => ({ name, calls: st.calls, errors: st.errors }))
      .sort((a, b) => b.calls - a.calls),
    skills: [...skills.entries()]
      .map(([name, sk]) => ({ name, calls: sk.calls, lastAt: sk.lastAt }))
      .sort((a, b) => b.calls - a.calls),
  };
}

export async function runUsageSubcommand(
  daysRaw: string | undefined,
  ctx: SubcommandContext,
): Promise<SubcommandResult> {
  const json = Boolean(ctx.json);
  const normalized = (daysRaw ?? '7').trim().toLowerCase();
  if (normalized !== '7' && normalized !== '30' && normalized !== 'all') {
    return errResult(
      json,
      EXIT_USAGE,
      `Invalid --days value "${daysRaw}". Valid values: 7, 30, all`,
    );
  }

  try {
    return await withCore(ctx, async (core) => {
      const stats = await core.getUsageStats();
      const summary =
        normalized === '7'
          ? summarizeUsageRange(stats, '7d')
          : normalized === '30'
            ? summarizeUsageRange(stats, '30d')
            : summarizeAllUsage(stats);

      const lines: string[] = [
        `Usage (${normalized === 'all' ? 'all time' : `last ${normalized} days`}):`,
        `  Requests:      ${formatUsageCount(summary.requests)}`,
        `  Sessions:      ${formatUsageCount(summary.sessions)}`,
        `  Active days:   ${summary.recordedDays}`,
        `  Total tokens:  ${formatUsageTokens(summary.totalTokens)} (hit: ${formatUsageTokens(summary.tokens.hit)}, miss: ${formatUsageTokens(summary.tokens.miss)}, out: ${formatUsageTokens(summary.tokens.output)})`,
      ];

      if (summary.models.length > 0) {
        lines.push('  Models:');
        for (const m of summary.models.slice(0, 10)) {
          lines.push(
            `    - ${m.name}: ${formatUsageTokens(m.total)} (${formatUsageCount(m.requests)} reqs)`,
          );
        }
      }
      if (summary.tools.length > 0) {
        lines.push('  Top tools:');
        for (const t of summary.tools.slice(0, 10)) {
          lines.push(
            `    - ${t.name}: ${formatUsageCount(t.calls)} calls${t.errors > 0 ? ` (${t.errors} errors)` : ''}`,
          );
        }
      }
      if (summary.skills.length > 0) {
        lines.push('  Top skills:');
        for (const s of summary.skills.slice(0, 10)) {
          lines.push(`    - ${s.name}: ${formatUsageCount(s.calls)} calls`);
        }
      }

      return okResult(
        json,
        {
          days: normalized,
          since: stats.since,
          updatedAt: stats.updatedAt,
          summary,
        },
        lines.join('\n'),
      );
    });
  } catch (err) {
    return errResult(
      json,
      EXIT_ERROR,
      err instanceof Error ? err.message : String(err),
    );
  }
}

// ============================================================================
// 7. browser [status|on|off]
// ============================================================================

function formatBrowserStatusText(status: BrowserControlStatus): string {
  const lines = [
    `Browser control: ${status.enabled ? 'ON' : 'OFF'} (config: ${status.configEnabled ? 'enabled' : 'disabled'})`,
    `  chrome MCP:      ${status.mcpInstalled ? `installed (${status.mcpConnectStatus ?? 'unknown'})` : 'not installed'}`,
    `  chrome-use skill: ${status.skillInstalled ? `installed (${status.skillPath})` : 'not installed'}`,
  ];
  if (status.mcpError) {
    lines.push(`  MCP error:       ${sanitizeText(status.mcpError)}`);
  }
  return lines.join('\n');
}

export async function runBrowserSubcommand(
  args: readonly string[],
  ctx: SubcommandContext,
): Promise<SubcommandResult> {
  const json = Boolean(ctx.json);
  const action = (args[0] ?? 'status').toLowerCase();

  if (action !== 'status' && action !== 'on' && action !== 'off') {
    return errResult(
      json,
      EXIT_USAGE,
      `Unknown browser action "${action}". Use: status | on | off`,
    );
  }

  try {
    return await withCore(ctx, async (core, semaRootDir) => {
      const manager = new BrowserControlManager({
        semaRootDir,
        mcpService: core,
        skillsService: core,
        ...(ctx.resourcesDir ? { resourcesDir: ctx.resourcesDir } : {}),
      });

      const status =
        action === 'status'
          ? await manager.getStatus()
          : await manager.setEnabled(action === 'on');

      return okResult(
        json,
        { action, status },
        formatBrowserStatusText(status),
      );
    });
  } catch (err) {
    return errResult(
      json,
      EXIT_ERROR,
      err instanceof Error ? err.message : String(err),
    );
  }
}

async function writeAndFlush(
  stream: NodeJS.WriteStream,
  text: string,
): Promise<void> {
  if (!text) return;
  const ok = stream.write(`${text}\n`);
  if (!ok) {
    await new Promise<void>((resolve) => stream.once('drain', resolve));
  }
}

export async function emitSubcommandResult(
  result: SubcommandResult,
): Promise<never> {
  await writeAndFlush(process.stdout, result.stdout);
  await writeAndFlush(process.stderr, result.stderr);
  process.exit(result.exitCode);
}
