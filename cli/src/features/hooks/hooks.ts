import {
  HOOK_EVENTS,
  TOOL_HOOK_EVENTS,
  type CliCreateHookInput,
  type CliHookEntryInfo,
  type CliHookEventName,
  type CliHookSource,
  type CliHooksInfo,
} from './types.js';

export interface HookEntryActions {
  readonly readonly: boolean;
  readonly canToggle: boolean;
  readonly canDelete: boolean;
  readonly canEdit: boolean;
}

export interface HookEventGroup {
  readonly event: string;
  readonly entries: readonly CliHookEntryInfo[];
}

export interface HookDraftInput {
  readonly scope: 'user' | 'project';
  readonly event: string;
  readonly matcher: string;
  readonly command: string;
  readonly timeoutText: string;
  readonly failClosed: boolean;
}

export type HookValidationResult =
  | { readonly ok: true; readonly hook: CliCreateHookInput }
  | {
      readonly ok: false;
      readonly errorKey:
        | 'hooks.err.eventInvalid'
        | 'hooks.err.commandRequired'
        | 'hooks.err.timeoutInvalid';
    };

const SOURCE_ORDER: Readonly<Record<CliHookSource, number>> = {
  project: 0,
  user: 1,
  plugin: 2,
  host: 3,
};

export function isToolHookEvent(event: string): boolean {
  return TOOL_HOOK_EVENTS.has(event);
}

export function isValidHookEvent(event: string): event is CliHookEventName {
  return (HOOK_EVENTS as readonly string[]).includes(event);
}

export function getHookEntryActions(entry: CliHookEntryInfo): HookEntryActions {
  const isHost = entry.source === 'host';
  const isOwnConfig = entry.source === 'project' || entry.source === 'user';
  const hasId = Boolean(entry.id);
  return {
    readonly: isHost,
    canToggle: hasId && !isHost && entry.status === 'ok',
    canDelete: hasId && isOwnConfig,
    canEdit: Boolean(entry.filePath) && isOwnConfig,
  };
}

export function groupHooksByEvent(
  info: CliHooksInfo | null,
): readonly HookEventGroup[] {
  if (!info?.events) return [];
  const known = HOOK_EVENTS.filter((e) => (info.events[e]?.length ?? 0) > 0);
  const extra = Object.keys(info.events)
    .filter(
      (e) =>
        !(HOOK_EVENTS as readonly string[]).includes(e) &&
        (info.events[e]?.length ?? 0) > 0,
    )
    .sort((a, b) => a.localeCompare(b));

  const groups: HookEventGroup[] = [];
  for (const event of [...known, ...extra]) {
    const raw = info.events[event] ?? [];
    const sorted = [...raw].sort((a, b) => {
      const sa = SOURCE_ORDER[a.source] ?? 9;
      const sb = SOURCE_ORDER[b.source] ?? 9;
      if (sa !== sb) return sa - sb;
      return a.command.localeCompare(b.command);
    });
    if (sorted.length > 0) {
      groups.push({ event, entries: sorted });
    }
  }
  return groups;
}

export function flattenHookEntries(
  info: CliHooksInfo | null,
): readonly CliHookEntryInfo[] {
  return groupHooksByEvent(info).flatMap((g) => g.entries);
}

export function validateAndBuildHookInput(
  draft: HookDraftInput,
): HookValidationResult {
  if (!isValidHookEvent(draft.event)) {
    return { ok: false, errorKey: 'hooks.err.eventInvalid' };
  }
  const command = draft.command.trim();
  if (!command) {
    return { ok: false, errorKey: 'hooks.err.commandRequired' };
  }

  let timeout: number | undefined;
  const timeoutTrimmed = draft.timeoutText.trim();
  if (timeoutTrimmed) {
    const parsed = Number(timeoutTrimmed);
    if (!Number.isFinite(parsed) || parsed <= 0 || !Number.isInteger(parsed)) {
      return { ok: false, errorKey: 'hooks.err.timeoutInvalid' };
    }
    timeout = parsed;
  }

  const matcherTrimmed = draft.matcher.trim();
  const matcher =
    isToolHookEvent(draft.event) && matcherTrimmed ? matcherTrimmed : undefined;

  return {
    ok: true,
    hook: {
      scope: draft.scope,
      event: draft.event,
      command,
      ...(matcher ? { matcher } : {}),
      ...(timeout !== undefined ? { timeout } : {}),
      ...(draft.failClosed ? { failClosed: true } : {}),
    },
  };
}
