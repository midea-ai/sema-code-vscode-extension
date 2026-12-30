export const HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Stop',
  'SessionEnd',
  'PreCompact',
  'SubagentStart',
  'SubagentStop',
] as const;

export type CliHookEventName = (typeof HOOK_EVENTS)[number];

export const TOOL_HOOK_EVENTS: ReadonlySet<string> = new Set([
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
]);

export type CliHookSource = 'host' | 'user' | 'project' | 'plugin';

export interface CliHookEntryInfo {
  readonly id: string;
  readonly enabled: boolean;
  readonly event: string;
  readonly source: CliHookSource;
  readonly pluginName?: string;
  readonly matcher?: string;
  readonly command: string;
  readonly timeout?: number;
  readonly status: 'ok' | 'skipped' | 'invalid';
  readonly statusReason?: string;
  readonly filePath?: string;
}

export interface CliCreateHookInput {
  readonly scope: 'user' | 'project';
  readonly event: CliHookEventName;
  readonly matcher?: string;
  readonly command: string;
  readonly timeout?: number;
  readonly failClosed?: boolean;
}

export interface CliHookParseError {
  readonly source: CliHookSource;
  readonly pluginName?: string;
  readonly message: string;
}

export interface CliHooksInfo {
  readonly userConfigPath: string;
  readonly projectConfigPath: string;
  readonly userConfigExists: boolean;
  readonly projectConfigExists: boolean;
  readonly parseErrors: readonly CliHookParseError[];
  readonly events: Readonly<Record<string, readonly CliHookEntryInfo[]>>;
}

export interface HooksManagementService {
  getHooksInfo(refresh?: boolean): Promise<CliHooksInfo>;
  addHook(hookConf: CliCreateHookInput): Promise<CliHooksInfo>;
  removeHook(id: string): Promise<CliHooksInfo>;
  enableHook(id: string): Promise<CliHooksInfo>;
  disableHook(id: string): Promise<CliHooksInfo>;
}
