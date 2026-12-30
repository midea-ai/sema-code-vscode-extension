import type {
  CliMcpGroupScope,
  CliMcpScope,
  CliMcpServerConfig,
  CliMcpServerInfo,
  CliMcpTransport,
} from './types.js';

export const MCP_GROUP_ORDER: readonly CliMcpGroupScope[] = [
  'builtin',
  'project',
  'user',
  'plugin',
];

export interface McpScopeActions {
  readonly canEdit: boolean;
  readonly canDelete: boolean;
  readonly canToggle: boolean;
  readonly canReconnect: boolean;
  readonly readonly: boolean;
}

export function normalizeMcpGroupScope(scope?: CliMcpScope): CliMcpGroupScope {
  if (scope === 'host') return 'builtin';
  if (scope === 'local' || scope === 'project') return 'project';
  if (scope === 'plugin') return 'plugin';
  return 'user';
}

export function getMcpActions(scope?: CliMcpScope): McpScopeActions {
  const group = normalizeMcpGroupScope(scope);
  switch (group) {
    case 'builtin':
      return {
        canEdit: false,
        canDelete: false,
        canToggle: false,
        canReconnect: true,
        readonly: true,
      };
    case 'plugin':
      return {
        canEdit: false,
        canDelete: false,
        canToggle: true,
        canReconnect: true,
        readonly: true,
      };
    case 'project':
    case 'user':
      return {
        canEdit: true,
        canDelete: true,
        canToggle: true,
        canReconnect: true,
        readonly: false,
      };
  }
}

export function getMcpToolCounts(info: CliMcpServerInfo): {
  readonly enabled: number;
  readonly total: number;
} {
  const total = info.tools.length;
  if (total === 0) return { enabled: 0, total: 0 };
  const useTools = info.config.useTools;
  if (useTools === null || useTools === undefined) {
    return { enabled: total, total };
  }
  const allowSet = new Set(useTools);
  const enabled = info.tools.filter((tool) => allowSet.has(tool.name)).length;
  return { enabled, total };
}

export function sortMcpServers(
  list: readonly CliMcpServerInfo[],
): CliMcpServerInfo[] {
  const rank = (scope?: CliMcpScope) =>
    MCP_GROUP_ORDER.indexOf(normalizeMcpGroupScope(scope));
  return [...list].sort((a, b) => {
    const scopeDiff =
      rank(a.scope ?? a.config.scope) - rank(b.scope ?? b.config.scope);
    if (scopeDiff !== 0) return scopeDiff;
    const enabledDiff = Number(a.status === false) - Number(b.status === false);
    if (enabledDiff !== 0) return enabledDiff;
    return a.config.name.localeCompare(b.config.name);
  });
}

export function parseMcpArgs(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

export interface AddMcpFormInput {
  readonly name: string;
  readonly transport: CliMcpTransport;
  readonly scope: 'project' | 'user';
  readonly command?: string;
  readonly argsText?: string;
  readonly url?: string;
  readonly description?: string;
}

export type ValidateMcpResult =
  | { readonly ok: true; readonly config: CliMcpServerConfig }
  | {
      readonly ok: false;
      readonly errorKey:
        | 'mcp.form.error.nameRequired'
        | 'mcp.form.error.commandRequired'
        | 'mcp.form.error.urlRequired'
        | 'mcp.form.error.invalidUrl';
    };

export function validateAndBuildMcpConfig(
  input: AddMcpFormInput,
): ValidateMcpResult {
  const name = input.name.trim();
  if (!name) {
    return { ok: false, errorKey: 'mcp.form.error.nameRequired' };
  }

  const description = input.description?.trim() || undefined;
  if (input.transport === 'stdio') {
    const command = (input.command ?? '').trim();
    if (!command) {
      return { ok: false, errorKey: 'mcp.form.error.commandRequired' };
    }
    const args = parseMcpArgs(input.argsText ?? '');
    return {
      ok: true,
      config: {
        name,
        transport: 'stdio',
        scope: input.scope,
        enabled: true,
        command,
        ...(args.length > 0 ? { args } : {}),
        ...(description ? { description } : {}),
      },
    };
  }

  const url = (input.url ?? '').trim();
  if (!url) {
    return { ok: false, errorKey: 'mcp.form.error.urlRequired' };
  }
  if (!/^https?:\/\/\S+$/i.test(url)) {
    return { ok: false, errorKey: 'mcp.form.error.invalidUrl' };
  }
  return {
    ok: true,
    config: {
      name,
      transport: input.transport,
      scope: input.scope,
      enabled: true,
      url,
      ...(description ? { description } : {}),
    },
  };
}
