/**
 * CLI-owned Skills management types & service contract.
 * Free of `sema-core` imports.
 */

export type CliSkillScope = 'host' | 'user' | 'project' | 'plugin' | 'builtin';
export type CliSkillGroupScope = 'builtin' | 'project' | 'user' | 'plugin';

export interface CliSkillInfo {
  readonly name: string;
  readonly description: string;
  readonly prompt: string;
  readonly locate?: CliSkillScope;
  readonly filePath?: string;
  readonly status: boolean;
  readonly private?: boolean;
}

export interface SkillsManagementService {
  getSkillsInfo(refresh?: boolean): Promise<readonly CliSkillInfo[]>;
  enableSkill(name: string): Promise<readonly CliSkillInfo[]>;
  disableSkill(name: string): Promise<readonly CliSkillInfo[]>;
  removeSkill(name: string): Promise<readonly CliSkillInfo[]>;
}
