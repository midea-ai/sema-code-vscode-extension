import { spawnSync } from 'node:child_process';
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  getCliConfigPath,
  loadCliConfig,
  normalizeAgentMode,
  normalizePermissionLevel,
} from '../config/cliConfig.js';
import { CoreAdapter } from '../core/CoreAdapter.js';
import {
  resolveBuiltinResourcesDir,
  scanBuiltinDefaultSkills,
} from '../features/builtin-resources/syncBuiltinSkills.js';
import type { CliHooksInfo } from '../features/hooks/types.js';
import type { CliMcpServerInfo } from '../features/mcp/types.js';
import { parseModelFullName } from '../features/model/presets.js';
import type {
  CliApiTestParams,
  CliApiTestResult,
  CliModelData,
  CliModelProfile,
} from '../features/model/types.js';
import type { CliSkillInfo } from '../features/skills/types.js';
import { THEME_IDS } from '../render/theme.js';
import { sanitizeText, sanitizeValue } from './sanitize.js';

export type DoctorStatus = 'ok' | 'warn' | 'fail';

export interface DoctorCheckItem {
  readonly id: string;
  readonly label: string;
  readonly status: DoctorStatus;
  readonly summary: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly hint?: string;
}

export interface DoctorReport {
  readonly ok: boolean;
  readonly timestamp: string;
  readonly pkgName: string;
  readonly pkgVersion: string;
  readonly cwd: string;
  readonly semaRootDir: string;
  readonly summary: {
    readonly ok: number;
    readonly warn: number;
    readonly fail: number;
  };
  readonly checks: readonly DoctorCheckItem[];
}

export interface CommandRunResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: string;
}

export type DoctorCommandRunner = (
  cmd: string,
  args: readonly string[],
) => CommandRunResult;

export interface DoctorCoreClient {
  getModelData(): Promise<CliModelData>;
  getModelProfile(provider: string, modelName: string): CliModelProfile | null;
  testApiConnection(params: CliApiTestParams): Promise<CliApiTestResult>;
  getMCPServerInfo(): Promise<readonly CliMcpServerInfo[]>;
  getSkillsInfo(refresh?: boolean): Promise<readonly CliSkillInfo[]>;
  getHooksInfo(refresh?: boolean): Promise<CliHooksInfo>;
  dispose(): Promise<void>;
}

export interface RunDoctorOptions {
  readonly cwd: string;
  readonly pkgName: string;
  readonly pkgVersion: string;
  readonly checkApi?: boolean;
  readonly model?: string;
  readonly semaRootDir?: string;
  readonly nodeVersion?: string;
  readonly resourcesDir?: string | null;
  readonly commandRunner?: DoctorCommandRunner;
  readonly coreAdapter?: DoctorCoreClient;
}

const MIN_NODE_MAJOR = 20;

function defaultCommandRunner(
  cmd: string,
  args: readonly string[],
): CommandRunResult {
  const res = spawnSync(cmd, [...args], {
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
  });
  if (res.error) {
    return {
      ok: false,
      stdout: '',
      stderr: '',
      error: res.error.message,
    };
  }
  return {
    ok: res.status === 0,
    stdout: (res.stdout ?? '').trim(),
    stderr: (res.stderr ?? '').trim(),
    ...(res.status !== 0
      ? { error: `Exited with status ${String(res.status)}` }
      : {}),
  };
}

function checkNodeVersion(rawVersion: string): DoctorCheckItem {
  const cleaned = rawVersion.replace(/^v/, '');
  const major = Number.parseInt(cleaned.split('.')[0] ?? '', 10);
  const valid = Number.isFinite(major) && major >= MIN_NODE_MAJOR;
  return {
    id: 'node-version',
    label: 'Node.js version',
    status: valid ? 'ok' : 'fail',
    summary: valid
      ? `v${cleaned} (>= ${MIN_NODE_MAJOR}.0.0)`
      : `v${cleaned} (requires >= ${MIN_NODE_MAJOR}.0.0)`,
    details: {
      current: `v${cleaned}`,
      required: `>=${MIN_NODE_MAJOR}.0.0`,
    },
    ...(valid ? {} : { hint: `Upgrade Node.js to v${MIN_NODE_MAJOR} or higher.` }),
  };
}

function checkSemaRoot(semaRootDir: string): DoctorCheckItem {
  const probeFile = join(
    semaRootDir,
    `.doctor-rw-probe-${process.pid}-${Date.now()}.tmp`,
  );
  try {
    mkdirSync(semaRootDir, { recursive: true });
    accessSync(semaRootDir, fsConstants.R_OK | fsConstants.W_OK);
    writeFileSync(probeFile, 'ok\n', 'utf8');
    const content = readFileSync(probeFile, 'utf8').trim();
    unlinkSync(probeFile);
    if (content !== 'ok') {
      return {
        id: 'sema-root',
        label: 'SEMA_ROOT directory',
        status: 'fail',
        summary: `Read/write verification mismatch at ${semaRootDir}`,
        details: { path: semaRootDir, readable: true, writable: false },
        hint: 'Check filesystem permissions for SEMA_ROOT.',
      };
    }
    return {
      id: 'sema-root',
      label: 'SEMA_ROOT directory',
      status: 'ok',
      summary: `Readable & writable (${semaRootDir})`,
      details: { path: semaRootDir, readable: true, writable: true },
    };
  } catch (err) {
    try {
      if (existsSync(probeFile)) unlinkSync(probeFile);
    } catch {
      // Ignore cleanup error
    }
    const message = sanitizeText(
      err instanceof Error ? err.message : String(err),
    );
    return {
      id: 'sema-root',
      label: 'SEMA_ROOT directory',
      status: 'fail',
      summary: `Cannot read/write ${semaRootDir}: ${message}`,
      details: { path: semaRootDir, readable: false, writable: false, error: message },
      hint: 'Verify directory permissions or set SEMA_ROOT to a writable path.',
    };
  }
}

function checkCliConfig(semaRootDir: string): DoctorCheckItem {
  const configPath = getCliConfigPath(semaRootDir);
  if (!existsSync(configPath)) {
    return {
      id: 'cli-config',
      label: 'CLI config file',
      status: 'ok',
      summary: `Not created yet (using defaults; path: ${configPath})`,
      details: { path: configPath, exists: false },
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (err) {
    const message = sanitizeText(
      err instanceof Error ? err.message : String(err),
    );
    return {
      id: 'cli-config',
      label: 'CLI config file',
      status: 'fail',
      summary: `Invalid JSON in ${configPath}: ${message}`,
      details: { path: configPath, exists: true, parseError: message },
      hint: `Fix JSON syntax in ${configPath} or remove it to regenerate defaults.`,
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      id: 'cli-config',
      label: 'CLI config file',
      status: 'fail',
      summary: `Config root must be a JSON object (${configPath})`,
      details: { path: configPath, exists: true },
      hint: `Replace ${configPath} with a valid JSON object.`,
    };
  }

  const raw = parsed as Record<string, unknown>;
  const warnings: string[] = [];

  if (
    raw.defaultPermissionLevel !== undefined &&
    (typeof raw.defaultPermissionLevel !== 'string' ||
      !normalizePermissionLevel(raw.defaultPermissionLevel))
  ) {
    warnings.push('defaultPermissionLevel');
  }
  if (
    raw.defaultAgentMode !== undefined &&
    (typeof raw.defaultAgentMode !== 'string' ||
      !normalizeAgentMode(raw.defaultAgentMode))
  ) {
    warnings.push('defaultAgentMode');
  }
  if (raw.lang !== undefined && raw.lang !== 'zh' && raw.lang !== 'en') {
    warnings.push('lang');
  }
  if (
    raw.theme !== undefined &&
    (typeof raw.theme !== 'string' ||
      !THEME_IDS.includes(raw.theme.trim().toLowerCase() as (typeof THEME_IDS)[number]))
  ) {
    warnings.push('theme');
  }

  if (warnings.length > 0) {
    return {
      id: 'cli-config',
      label: 'CLI config file',
      status: 'warn',
      summary: `Valid JSON, but invalid values for: ${warnings.join(', ')}`,
      details: { path: configPath, exists: true, invalidFields: warnings },
      hint: 'Run `sema-code config set <key> <value>` to correct invalid fields.',
    };
  }

  const effective = loadCliConfig(semaRootDir);
  return {
    id: 'cli-config',
    label: 'CLI config file',
    status: 'ok',
    summary: `Valid (${configPath})`,
    details: {
      path: configPath,
      exists: true,
      lang: effective.lang,
      theme: effective.theme,
      defaultPermissionLevel: effective.defaultPermissionLevel,
      defaultAgentMode: effective.defaultAgentMode,
    },
  };
}

function checkExternalTools(runner: DoctorCommandRunner): DoctorCheckItem {
  const gitRes = runner('git', ['--version']);
  const rgRes = runner('rg', ['--version']);

  const gitVersion = gitRes.ok ? gitRes.stdout.split(/\r?\n/)[0] ?? '' : null;
  const rgVersion = rgRes.ok ? rgRes.stdout.split(/\r?\n/)[0] ?? '' : null;

  const missing: string[] = [];
  if (!gitRes.ok) missing.push('git');
  if (!rgRes.ok) missing.push('ripgrep (rg)');

  return {
    id: 'external-tools',
    label: 'Git & ripgrep',
    status: missing.length === 0 ? 'ok' : 'warn',
    summary:
      missing.length === 0
        ? `${gitVersion}; ${rgVersion}`
        : `Missing or unavailable: ${missing.join(', ')}`,
    details: {
      git: {
        available: gitRes.ok,
        version: gitVersion,
        ...(gitRes.error ? { error: sanitizeText(gitRes.error) } : {}),
      },
      ripgrep: {
        available: rgRes.ok,
        version: rgVersion,
        ...(rgRes.error ? { error: sanitizeText(rgRes.error) } : {}),
      },
    },
    ...(missing.length > 0
      ? {
          hint: 'Install missing tools (e.g. git and ripgrep) for full Git review and fast code search.',
        }
      : {}),
  };
}

function checkBuiltinResources(
  semaRootDir: string,
  pkgVersion: string,
  resourcesDirOverride?: string | null,
): DoctorCheckItem {
  const resourcesDir =
    resourcesDirOverride !== undefined
      ? resourcesDirOverride
      : resolveBuiltinResourcesDir();
  if (!resourcesDir || !existsSync(resourcesDir)) {
    return {
      id: 'builtin-resources',
      label: 'Built-in resources',
      status: 'warn',
      summary: 'Bundled resources directory not found',
      details: { resourcesDir: resourcesDir ?? null },
      hint: 'Reinstall sema-code if built-in skills or assets are missing.',
    };
  }

  const defaultSkills = scanBuiltinDefaultSkills(resourcesDir);
  const config = loadCliConfig(semaRootDir);
  const handledSet = new Set(config.handledDefaultSkills);
  const pendingSkills = defaultSkills
    .filter((s) => !handledSet.has(s.id))
    .map((s) => s.id);
  const versionMatched = config.builtinResourcesVersion === pkgVersion;

  const synced = versionMatched && pendingSkills.length === 0;
  return {
    id: 'builtin-resources',
    label: 'Built-in resources',
    status: synced ? 'ok' : 'warn',
    summary: synced
      ? `Synced v${pkgVersion} (${defaultSkills.length} default skills)`
      : `Sync pending (recorded: ${config.builtinResourcesVersion || 'none'}, current: v${pkgVersion}, pending skills: ${pendingSkills.length})`,
    details: {
      resourcesDir,
      pkgVersion,
      recordedVersion: config.builtinResourcesVersion || null,
      defaultSkills: defaultSkills.map((s) => s.id),
      handledDefaultSkills: [...config.handledDefaultSkills],
      pendingSkills,
    },
    ...(synced
      ? {}
      : {
          hint: 'Start interactive `sema-code` once to sync bundled default skills.',
        }),
  };
}

async function checkModels(
  core: DoctorCoreClient,
  options: { readonly checkApi?: boolean; readonly model?: string },
): Promise<DoctorCheckItem> {
  try {
    const modelData = await core.getModelData();
    const count = modelData.modelList.length;
    const mainModel = modelData.taskConfig.main || modelData.modelName || '';
    const quickModel = modelData.taskConfig.quick || '';
    const imageModel = modelData.taskConfig.image || '';

    if (count === 0) {
      return {
        id: 'models',
        label: 'Model configuration',
        status: 'warn',
        summary: 'No models configured',
        details: {
          count: 0,
          main: null,
          quick: null,
          image: null,
        },
        hint: 'Launch `sema-code` and run `/model` to add and configure a model.',
      };
    }

    let apiCheck:
      | {
          readonly target: string;
          readonly success: boolean;
          readonly message: string;
        }
      | undefined;

    if (options.checkApi) {
      const target = options.model?.trim() || mainModel || modelData.modelList[0];
      const { provider, modelName } = parseModelFullName(target);
      const profile = core.getModelProfile(provider, modelName);
      if (!profile) {
        apiCheck = {
          target,
          success: false,
          message: `Model profile not found for "${target}"`,
        };
      } else {
        const res = await core.testApiConnection({
          provider: profile.provider,
          baseURL: profile.baseURL ?? '',
          apiKey: profile.apiKey,
          modelName: profile.modelName,
          adapt: profile.adapt,
        });
        apiCheck = {
          target,
          success: res.success,
          message: sanitizeText(res.message || (res.success ? 'OK' : 'Failed')),
        };
      }
    }

    const status: DoctorStatus =
      apiCheck && !apiCheck.success ? 'fail' : mainModel ? 'ok' : 'warn';

    const parts = [
      `${count} configured`,
      mainModel ? `main: ${mainModel}` : 'main: (unset)',
    ];
    if (quickModel) parts.push(`quick: ${quickModel}`);
    if (apiCheck) {
      parts.push(
        `API(${apiCheck.target}): ${apiCheck.success ? 'ok' : 'failed'}`,
      );
    }

    return {
      id: 'models',
      label: 'Model configuration',
      status,
      summary: parts.join(' · '),
      details: sanitizeValue({
        count,
        main: mainModel || null,
        quick: quickModel || null,
        image: imageModel || null,
        models: [...modelData.modelList],
        ...(apiCheck ? { apiCheck } : {}),
      }),
      ...(apiCheck && !apiCheck.success
        ? {
            hint: `API connectivity test failed: ${apiCheck.message}`,
          }
        : !mainModel
          ? { hint: 'Run `sema-code model use <name>` to set a main model.' }
          : {}),
    };
  } catch (err) {
    const message = sanitizeText(
      err instanceof Error ? err.message : String(err),
    );
    return {
      id: 'models',
      label: 'Model configuration',
      status: 'fail',
      summary: `Failed to inspect models: ${message}`,
      details: { error: message },
      hint: 'Verify ~/.sema/model.conf format and permissions.',
    };
  }
}

async function checkExtensions(
  core: DoctorCoreClient,
): Promise<DoctorCheckItem> {
  const issues: string[] = [];

  let mcpSummary = {
    total: 0,
    enabled: 0,
    connected: 0,
    errored: [] as Array<{ readonly name: string; readonly error: string }>,
  };
  try {
    const servers = await core.getMCPServerInfo();
    const enabled = servers.filter((s) => s.status !== false);
    const connected = servers.filter((s) => s.connectStatus === 'connected');
    const errored = servers
      .filter((s) => Boolean(s.error) || s.connectStatus === 'error')
      .map((s) => ({
        name: s.config.name,
        error: sanitizeText(s.error || 'connection error'),
      }));
    mcpSummary = {
      total: servers.length,
      enabled: enabled.length,
      connected: connected.length,
      errored,
    };
    if (errored.length > 0) {
      issues.push(
        `MCP errors (${errored.map((e) => e.name).join(', ')})`,
      );
    }
  } catch (err) {
    const message = sanitizeText(
      err instanceof Error ? err.message : String(err),
    );
    issues.push(`MCP load error: ${message}`);
  }

  let skillsSummary = {
    total: 0,
    enabled: 0,
    disabled: 0,
  };
  try {
    const skills = await core.getSkillsInfo(true);
    const enabled = skills.filter((s) => s.status !== false).length;
    skillsSummary = {
      total: skills.length,
      enabled,
      disabled: skills.length - enabled,
    };
  } catch (err) {
    const message = sanitizeText(
      err instanceof Error ? err.message : String(err),
    );
    issues.push(`Skills load error: ${message}`);
  }

  let hooksSummary = {
    events: 0,
    entries: 0,
    parseErrors: [] as Array<{ readonly source: string; readonly message: string }>,
    invalidEntries: 0,
  };
  try {
    const hooks = await core.getHooksInfo(true);
    const eventKeys = Object.keys(hooks.events);
    let entries = 0;
    let invalidEntries = 0;
    for (const list of Object.values(hooks.events)) {
      entries += list.length;
      invalidEntries += list.filter((item) => item.status !== 'ok').length;
    }
    const parseErrors = hooks.parseErrors.map((e) => ({
      source: e.source,
      message: sanitizeText(e.message),
    }));
    hooksSummary = {
      events: eventKeys.length,
      entries,
      parseErrors,
      invalidEntries,
    };
    if (parseErrors.length > 0) {
      issues.push(`Hooks parse errors (${parseErrors.length})`);
    }
    if (invalidEntries > 0) {
      issues.push(`Hooks with non-ok status (${invalidEntries})`);
    }
  } catch (err) {
    const message = sanitizeText(
      err instanceof Error ? err.message : String(err),
    );
    issues.push(`Hooks load error: ${message}`);
  }

  const hasParseFailure = hooksSummary.parseErrors.length > 0;
  const status: DoctorStatus = hasParseFailure
    ? 'fail'
    : issues.length > 0
      ? 'warn'
      : 'ok';

  return {
    id: 'extensions',
    label: 'MCP / Skills / Hooks',
    status,
    summary:
      issues.length === 0
        ? `MCP: ${mcpSummary.total} (${mcpSummary.enabled} enabled) · Skills: ${skillsSummary.total} (${skillsSummary.enabled} enabled) · Hooks: ${hooksSummary.entries}`
        : issues.join('; '),
    details: sanitizeValue({
      mcp: mcpSummary,
      skills: skillsSummary,
      hooks: hooksSummary,
    }),
    ...(issues.length > 0
      ? {
          hint: 'Inspect broken MCP server configs or hook JSON files reported above.',
        }
      : {}),
  };
}

export async function runDoctor(
  options: RunDoctorOptions,
): Promise<DoctorReport> {
  const cwd = resolve(options.cwd);
  const semaRootDir = options.semaRootDir ?? CoreAdapter.getSemaRootDir();
  const runner = options.commandRunner ?? defaultCommandRunner;

  const checks: DoctorCheckItem[] = [];
  checks.push(checkNodeVersion(options.nodeVersion ?? process.versions.node));
  checks.push(checkSemaRoot(semaRootDir));
  checks.push(checkCliConfig(semaRootDir));
  checks.push(checkExternalTools(runner));
  checks.push(
    checkBuiltinResources(
      semaRootDir,
      options.pkgVersion,
      options.resourcesDir,
    ),
  );

  let ownedCore: CoreAdapter | null = null;
  let core: DoctorCoreClient;
  if (options.coreAdapter) {
    core = options.coreAdapter;
  } else {
    const cliConfig = loadCliConfig(semaRootDir);
    ownedCore = new CoreAdapter({
      workingDir: cwd,
      lang: cliConfig.lang,
      logLevel: 'none',
    });
    core = ownedCore;
  }

  try {
    checks.push(
      await checkModels(core, {
        checkApi: options.checkApi,
        model: options.model,
      }),
    );
    checks.push(await checkExtensions(core));
  } finally {
    if (ownedCore) {
      await ownedCore.dispose();
    }
  }

  let okCount = 0;
  let warnCount = 0;
  let failCount = 0;
  for (const item of checks) {
    if (item.status === 'ok') okCount += 1;
    else if (item.status === 'warn') warnCount += 1;
    else failCount += 1;
  }

  return sanitizeValue({
    ok: failCount === 0,
    timestamp: new Date().toISOString(),
    pkgName: options.pkgName,
    pkgVersion: options.pkgVersion,
    cwd,
    semaRootDir,
    summary: {
      ok: okCount,
      warn: warnCount,
      fail: failCount,
    },
    checks,
  });
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [];
  lines.push(`${report.pkgName} v${report.pkgVersion} doctor`);
  lines.push(`SEMA_ROOT: ${report.semaRootDir}`);
  lines.push(`CWD:       ${report.cwd}`);
  lines.push('');

  for (const item of report.checks) {
    const badge =
      item.status === 'ok'
        ? '[OK]  '
        : item.status === 'warn'
          ? '[WARN]'
          : '[FAIL]';
    lines.push(`${badge} ${item.label}: ${item.summary}`);
    if (item.hint) {
      lines.push(`       Hint: ${item.hint}`);
    }
  }

  lines.push('');
  lines.push(
    `Summary: ${report.summary.ok} passed, ${report.summary.warn} warning(s), ${report.summary.fail} failed`,
  );
  return lines.join('\n');
}
