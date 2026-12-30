import type {
  CliAgentGroupScope,
  CliAgentInfo,
  CliAgentScope,
  CliCreateAgentInput,
} from './types.js';

export const AGENT_GROUP_ORDER: readonly CliAgentGroupScope[] = [
  'builtin',
  'project',
  'user',
  'plugin',
];

export interface AgentScopeActions {
  readonly canDelete: boolean;
  readonly canEdit: boolean;
  readonly readonly: boolean;
}

export function normalizeAgentGroupScope(
  locate?: CliAgentScope,
): CliAgentGroupScope {
  if (locate === 'host' || locate === 'builtin') return 'builtin';
  if (locate === 'project') return 'project';
  if (locate === 'plugin') return 'plugin';
  return 'user';
}

export function getAgentActions(
  locate?: CliAgentScope,
  filePath?: string,
): AgentScopeActions {
  const group = normalizeAgentGroupScope(locate);
  switch (group) {
    case 'builtin':
      return { canDelete: false, canEdit: false, readonly: true };
    case 'plugin':
      return { canDelete: false, canEdit: Boolean(filePath), readonly: true };
    case 'project':
    case 'user':
      return { canDelete: true, canEdit: Boolean(filePath), readonly: false };
  }
}

export function sortAgents(list: readonly CliAgentInfo[]): CliAgentInfo[] {
  const rank = (locate?: CliAgentScope) =>
    AGENT_GROUP_ORDER.indexOf(normalizeAgentGroupScope(locate));
  return [...list].sort((a, b) => {
    const scopeDiff = rank(a.locate) - rank(b.locate);
    if (scopeDiff !== 0) return scopeDiff;
    return a.name.localeCompare(b.name);
  });
}

export function parseAgentTools(raw: string): readonly string[] | '*' {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '*') return '*';
  const items = trimmed
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : '*';
}

export interface AddAgentFormInput {
  readonly name: string;
  readonly description: string;
  readonly model: string;
  readonly toolsText: string;
  readonly prompt: string;
  readonly locate: 'project' | 'user';
}

export type ValidateAgentResult =
  | { readonly ok: true; readonly agent: CliCreateAgentInput }
  | {
      readonly ok: false;
      readonly errorKey:
        | 'agents.form.error.nameRequired'
        | 'agents.form.error.descRequired'
        | 'agents.form.error.promptRequired';
    };

export function validateAndBuildAgentInput(
  input: AddAgentFormInput,
): ValidateAgentResult {
  const name = input.name.trim();
  if (!name) {
    return { ok: false, errorKey: 'agents.form.error.nameRequired' };
  }
  const description = input.description.trim();
  if (!description) {
    return { ok: false, errorKey: 'agents.form.error.descRequired' };
  }
  const prompt = input.prompt.trim();
  if (!prompt) {
    return { ok: false, errorKey: 'agents.form.error.promptRequired' };
  }
  const model = input.model.trim() || 'main';
  return {
    ok: true,
    agent: {
      name,
      description,
      model,
      tools: parseAgentTools(input.toolsText),
      prompt,
      locate: input.locate,
    },
  };
}
