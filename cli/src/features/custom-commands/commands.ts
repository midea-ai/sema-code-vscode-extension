import type {
  CliCommandGroupScope,
  CliCommandScope,
  CliCreateCommandInput,
  CliCustomCommandInfo,
} from './types.js';

export const COMMAND_GROUP_ORDER: readonly CliCommandGroupScope[] = [
  'builtin',
  'project',
  'user',
  'plugin',
];

export interface CommandScopeActions {
  readonly canDelete: boolean;
  readonly canEdit: boolean;
  readonly readonly: boolean;
}

export function normalizeCommandGroupScope(
  locate?: CliCommandScope,
): CliCommandGroupScope {
  if (locate === 'host') return 'builtin';
  if (locate === 'project') return 'project';
  if (locate === 'plugin') return 'plugin';
  return 'user';
}

export function getCommandActions(
  locate?: CliCommandScope,
  filePath?: string,
): CommandScopeActions {
  const group = normalizeCommandGroupScope(locate);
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

export function sortCustomCommands(
  list: readonly CliCustomCommandInfo[],
): CliCustomCommandInfo[] {
  const rank = (locate?: CliCommandScope) =>
    COMMAND_GROUP_ORDER.indexOf(normalizeCommandGroupScope(locate));
  return [...list].sort((a, b) => {
    const scopeDiff = rank(a.locate) - rank(b.locate);
    if (scopeDiff !== 0) return scopeDiff;
    return a.name.localeCompare(b.name);
  });
}

export interface AddCommandFormInput {
  readonly name: string;
  readonly description: string;
  readonly argumentHint?: string;
  readonly prompt: string;
  readonly locate: 'project' | 'user';
}

export type ValidateCommandResult =
  | { readonly ok: true; readonly command: CliCreateCommandInput }
  | {
      readonly ok: false;
      readonly errorKey:
        | 'commands.form.error.nameRequired'
        | 'commands.form.error.invalidName'
        | 'commands.form.error.promptRequired';
    };

export function validateAndBuildCommandInput(
  input: AddCommandFormInput,
): ValidateCommandResult {
  const name = input.name.trim().replace(/^\/+/, '');
  if (!name) {
    return { ok: false, errorKey: 'commands.form.error.nameRequired' };
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(name)) {
    return { ok: false, errorKey: 'commands.form.error.invalidName' };
  }
  const prompt = input.prompt.trim();
  if (!prompt) {
    return { ok: false, errorKey: 'commands.form.error.promptRequired' };
  }
  const description = input.description.trim() || `/${name}`;
  const argumentHint = input.argumentHint?.trim() || undefined;
  return {
    ok: true,
    command: {
      name,
      description,
      ...(argumentHint ? { argumentHint } : {}),
      prompt,
      locate: input.locate,
    },
  };
}
