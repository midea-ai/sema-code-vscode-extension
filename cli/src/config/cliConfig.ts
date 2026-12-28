import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { CliLang } from '../i18n/index.js';
import { normalizeThemeId, type ThemeId } from '../render/theme.js';
import type { AgentMode, PermissionLevel } from '../session/types.js';

export const DEFAULT_CUSTOM_RULES: Readonly<Record<CliLang, string>> = {
  zh: '- 中文回答',
  en: '- Answer in English',
};

const ALL_BUILTIN_DEFAULT_RULES: readonly string[] = [
  '- 中文回答',
  '- Answer in English',
  '- Antworte auf Deutsch',
  '- Réponds en français',
  '- Rispondi in italiano',
];

export function isBuiltinCustomRules(rules: unknown): boolean {
  const current = String(rules ?? '').trim();
  if (!current) return true;
  return ALL_BUILTIN_DEFAULT_RULES.some((rule) => rule.trim() === current);
}

/**
 * CLI-local configuration keys that MUST NEVER be forwarded to sema-core.
 */
export interface CliLocalConfig {
  readonly defaultPermissionLevel: PermissionLevel;
  readonly defaultAgentMode: AgentMode;
  readonly showThinkingText: boolean;
  readonly theme: ThemeId;
  readonly notifyOnComplete: boolean;
  readonly enableBrowserControl: boolean;
  readonly builtinResourcesVersion: string;
  readonly handledDefaultSkills: readonly string[];
}

/**
 * Core configuration keys persisted in ~/.sema/cli/config.json and synced to sema-core.
 */
export interface CoreSyncableConfig {
  readonly lang: CliLang;
  readonly stream: boolean;
  readonly thinking: boolean;
  readonly customRules: string;
  readonly skipFileEditPermission: boolean;
  readonly skipShellExecPermission: boolean;
  readonly skipSkillPermission: boolean;
  readonly skipMCPToolPermission: boolean;
  readonly skipFetchUrlPermission: boolean;
  readonly skipExternalFileReadPermission: boolean;
  readonly enableInputPrediction: boolean;
  readonly enableToolSearch: boolean;
  readonly disableBackgroundTasks: boolean;
  readonly disableLLMLog: boolean;
  readonly disableEventLog: boolean;
}

export type CliConfig = CliLocalConfig & CoreSyncableConfig;

export const LOCAL_CLI_CONFIG_KEYS: ReadonlySet<string> = new Set([
  'defaultPermissionLevel',
  'defaultAgentMode',
  'showThinkingText',
  'theme',
  'notifyOnComplete',
  'builtinResourcesVersion',
  'handledDefaultSkills',
  // Legacy / non-core host keys that must never leak to core
  'enablePet',
  'enableBrowserControl',
  'modelOrder',
  'imageModelOrder',
]);

export const CORE_SYNCABLE_CONFIG_KEYS: readonly (keyof CoreSyncableConfig)[] = [
  'lang',
  'stream',
  'thinking',
  'customRules',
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
];

const CORE_KEY_SET: ReadonlySet<string> = new Set(CORE_SYNCABLE_CONFIG_KEYS);

export const DEFAULT_CLI_CONFIG: CliConfig = {
  // Debugging default: Ask (can switch anytime via --permission, /permission, or /config)
  defaultPermissionLevel: 'Ask',
  defaultAgentMode: 'Agent',
  showThinkingText: false,
  theme: 'default',
  notifyOnComplete: true,
  enableBrowserControl: false,
  builtinResourcesVersion: '',
  handledDefaultSkills: [],
  lang: 'zh',
  stream: true,
  thinking: true,
  customRules: DEFAULT_CUSTOM_RULES.zh,
  skipFileEditPermission: false,
  skipShellExecPermission: false,
  skipSkillPermission: false,
  skipMCPToolPermission: false,
  skipFetchUrlPermission: false,
  skipExternalFileReadPermission: true,
  enableInputPrediction: true,
  enableToolSearch: true,
  disableBackgroundTasks: false,
  disableLLMLog: true,
  disableEventLog: true,
};

export const VALID_PERMISSION_LEVELS: readonly PermissionLevel[] = [
  'Ask',
  'AutoEdit',
  'AutoRun',
  'Bypass',
];

export const VALID_AGENT_MODES: readonly AgentMode[] = [
  'Agent',
  'Plan',
  'Design',
];

export function normalizePermissionLevel(
  input: string | undefined,
): PermissionLevel | null {
  if (!input) return null;
  const lower = input.trim().toLowerCase();
  const matched = VALID_PERMISSION_LEVELS.find(
    (level) => level.toLowerCase() === lower,
  );
  return matched ?? null;
}

export function normalizeAgentMode(input: string | undefined): AgentMode | null {
  if (!input) return null;
  const lower = input.trim().toLowerCase();
  const matched = VALID_AGENT_MODES.find((mode) => mode.toLowerCase() === lower);
  return matched ?? null;
}

export function isCoreSyncableKey(key: string): key is keyof CoreSyncableConfig {
  return CORE_KEY_SET.has(key) && !LOCAL_CLI_CONFIG_KEYS.has(key);
}

/**
 * Filters a config object/patch so ONLY core-supported keys are returned.
 * Strictly strips CLI-local keys (`theme`, `showThinkingText`, `defaultPermissionLevel`, etc.).
 */
export function extractCoreConfigPatch(
  input: Partial<CliConfig> | Readonly<Record<string, unknown>>,
): Partial<CoreSyncableConfig> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (value === undefined) continue;
    if (isCoreSyncableKey(key)) {
      out[key] = value;
    }
  }
  return out as Partial<CoreSyncableConfig>;
}

/**
 * Computes the next config & core patch when switching UI language.
 * If `customRules` is still one of the builtin defaults, automatically updates it
 * to match the target language; user-customized rules are preserved intact.
 */
export function buildLanguageChangePatch(
  current: CliConfig,
  nextLang: CliLang,
): Partial<CliConfig> {
  if (isBuiltinCustomRules(current.customRules)) {
    return {
      lang: nextLang,
      customRules: DEFAULT_CUSTOM_RULES[nextLang],
    };
  }
  return { lang: nextLang };
}

export function getCliConfigPath(semaRootDir: string): string {
  return join(semaRootDir, 'cli', 'config.json');
}

function readBool(
  raw: Partial<Record<string, unknown>>,
  key: keyof CoreSyncableConfig | keyof CliLocalConfig,
  fallback: boolean,
): boolean {
  return typeof raw[key] === 'boolean' ? (raw[key] as boolean) : fallback;
}

export function loadCliConfig(semaRootDir: string): CliConfig {
  const filePath = getCliConfigPath(semaRootDir);
  if (!existsSync(filePath)) {
    return { ...DEFAULT_CLI_CONFIG };
  }
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<
      Record<string, unknown>
    >;
    const permission =
      typeof raw.defaultPermissionLevel === 'string'
        ? normalizePermissionLevel(raw.defaultPermissionLevel)
        : null;
    const mode =
      typeof raw.defaultAgentMode === 'string'
        ? normalizeAgentMode(raw.defaultAgentMode)
        : null;
    const lang: CliLang =
      raw.lang === 'en' ? 'en' : raw.lang === 'zh' ? 'zh' : DEFAULT_CLI_CONFIG.lang;
    const theme = normalizeThemeId(raw.theme);
    const customRules =
      typeof raw.customRules === 'string'
        ? raw.customRules
        : DEFAULT_CUSTOM_RULES[lang];
    const builtinResourcesVersion =
      typeof raw.builtinResourcesVersion === 'string'
        ? raw.builtinResourcesVersion
        : DEFAULT_CLI_CONFIG.builtinResourcesVersion;
    const handledDefaultSkills = Array.isArray(raw.handledDefaultSkills)
      ? raw.handledDefaultSkills.filter(
          (item): item is string => typeof item === 'string' && item.trim().length > 0,
        )
      : [...DEFAULT_CLI_CONFIG.handledDefaultSkills];

    return {
      defaultPermissionLevel:
        permission ?? DEFAULT_CLI_CONFIG.defaultPermissionLevel,
      defaultAgentMode: mode ?? DEFAULT_CLI_CONFIG.defaultAgentMode,
      showThinkingText: readBool(
        raw,
        'showThinkingText',
        DEFAULT_CLI_CONFIG.showThinkingText,
      ),
      theme,
      notifyOnComplete: readBool(
        raw,
        'notifyOnComplete',
        DEFAULT_CLI_CONFIG.notifyOnComplete,
      ),
      enableBrowserControl: readBool(
        raw,
        'enableBrowserControl',
        DEFAULT_CLI_CONFIG.enableBrowserControl,
      ),
      builtinResourcesVersion,
      handledDefaultSkills,
      lang,
      stream: readBool(raw, 'stream', DEFAULT_CLI_CONFIG.stream),
      thinking: readBool(raw, 'thinking', DEFAULT_CLI_CONFIG.thinking),
      customRules,
      skipFileEditPermission: readBool(
        raw,
        'skipFileEditPermission',
        DEFAULT_CLI_CONFIG.skipFileEditPermission,
      ),
      skipShellExecPermission: readBool(
        raw,
        'skipShellExecPermission',
        DEFAULT_CLI_CONFIG.skipShellExecPermission,
      ),
      skipSkillPermission: readBool(
        raw,
        'skipSkillPermission',
        DEFAULT_CLI_CONFIG.skipSkillPermission,
      ),
      skipMCPToolPermission: readBool(
        raw,
        'skipMCPToolPermission',
        DEFAULT_CLI_CONFIG.skipMCPToolPermission,
      ),
      skipFetchUrlPermission: readBool(
        raw,
        'skipFetchUrlPermission',
        DEFAULT_CLI_CONFIG.skipFetchUrlPermission,
      ),
      skipExternalFileReadPermission: readBool(
        raw,
        'skipExternalFileReadPermission',
        DEFAULT_CLI_CONFIG.skipExternalFileReadPermission,
      ),
      enableInputPrediction: readBool(
        raw,
        'enableInputPrediction',
        DEFAULT_CLI_CONFIG.enableInputPrediction,
      ),
      enableToolSearch: readBool(
        raw,
        'enableToolSearch',
        DEFAULT_CLI_CONFIG.enableToolSearch,
      ),
      disableBackgroundTasks: readBool(
        raw,
        'disableBackgroundTasks',
        DEFAULT_CLI_CONFIG.disableBackgroundTasks,
      ),
      disableLLMLog: readBool(
        raw,
        'disableLLMLog',
        DEFAULT_CLI_CONFIG.disableLLMLog,
      ),
      disableEventLog: readBool(
        raw,
        'disableEventLog',
        DEFAULT_CLI_CONFIG.disableEventLog,
      ),
    };
  } catch {
    return { ...DEFAULT_CLI_CONFIG };
  }
}

export function saveCliConfig(
  semaRootDir: string,
  config: Partial<CliConfig>,
): CliConfig {
  const current = loadCliConfig(semaRootDir);
  const next: CliConfig = {
    ...current,
    ...config,
    theme: config.theme !== undefined ? normalizeThemeId(config.theme) : current.theme,
  };
  const filePath = getCliConfigPath(semaRootDir);
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  renameSync(tmpPath, filePath);
  return next;
}
