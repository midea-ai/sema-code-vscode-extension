/**
 * CLI-owned Rules & Memory management types & service contract.
 * Free of `sema-core` imports.
 */

export type CliRuleScope = 'user' | 'project';

export interface CliRuleInfo {
  readonly prompt: string;
  readonly locate?: CliRuleScope;
  readonly from?: string;
  readonly filePath?: string;
}

export interface CliMemoryInfo {
  readonly prompt: string;
  readonly from?: string;
  readonly filePath?: string;
  readonly refFilePath?: readonly string[];
}

export interface CliMemoryIndexEntry {
  readonly title: string;
  readonly file: string;
  readonly hook: string;
  readonly resolvedPath: string;
}

export interface RulesMemoryManagementService {
  getRuleInfo(refresh?: boolean): Promise<readonly CliRuleInfo[]>;
  getMemoryInfo(refresh?: boolean): Promise<readonly CliMemoryInfo[]>;
}
