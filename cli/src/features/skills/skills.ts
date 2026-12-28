import type {
  CliSkillGroupScope,
  CliSkillInfo,
  CliSkillScope,
} from './types.js';

export const SKILL_GROUP_ORDER: readonly CliSkillGroupScope[] = [
  'builtin',
  'project',
  'user',
  'plugin',
];

export interface SkillScopeActions {
  readonly canToggle: boolean;
  readonly canDelete: boolean;
  readonly canEdit: boolean;
  readonly readonly: boolean;
}

export function normalizeSkillGroupScope(
  locate?: CliSkillScope,
): CliSkillGroupScope {
  if (locate === 'host' || locate === 'builtin') return 'builtin';
  if (locate === 'project') return 'project';
  if (locate === 'plugin') return 'plugin';
  return 'user';
}

export function getSkillActions(
  locate?: CliSkillScope,
  filePath?: string,
): SkillScopeActions {
  const group = normalizeSkillGroupScope(locate);
  switch (group) {
    case 'builtin':
      return {
        canToggle: false,
        canDelete: false,
        canEdit: false,
        readonly: true,
      };
    case 'plugin':
      return {
        canToggle: true,
        canDelete: false,
        canEdit: Boolean(filePath),
        readonly: true,
      };
    case 'project':
    case 'user':
      return {
        canToggle: true,
        canDelete: true,
        canEdit: Boolean(filePath),
        readonly: false,
      };
  }
}

export function sortSkills(list: readonly CliSkillInfo[]): CliSkillInfo[] {
  const rank = (locate?: CliSkillScope) =>
    SKILL_GROUP_ORDER.indexOf(normalizeSkillGroupScope(locate));
  return [...list].sort((a, b) => {
    const scopeDiff = rank(a.locate) - rank(b.locate);
    if (scopeDiff !== 0) return scopeDiff;
    const statusDiff = Number(a.status === false) - Number(b.status === false);
    if (statusDiff !== 0) return statusDiff;
    return a.name.localeCompare(b.name);
  });
}
