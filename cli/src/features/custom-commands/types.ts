/**
 * CLI-owned Custom Commands management types & service contract.
 * Free of `sema-core` imports.
 */

export type CliCommandScope = 'host' | 'user' | 'project' | 'plugin';
export type CliCommandGroupScope = 'builtin' | 'project' | 'user' | 'plugin';

export interface CliCustomCommandInfo {
  readonly name: string;
  readonly description: string;
  readonly argumentHint?: string | readonly string[];
  readonly prompt: string;
  readonly locate?: CliCommandScope;
  readonly filePath?: string;
  readonly private?: boolean;
}

export interface CliCreateCommandInput {
  readonly name: string;
  readonly description: string;
  readonly argumentHint?: string;
  readonly prompt: string;
  readonly locate: 'project' | 'user';
}

export interface CustomCommandsManagementService {
  getCommandsInfo(refresh?: boolean): Promise<readonly CliCustomCommandInfo[]>;
  addCommand(
    command: CliCreateCommandInput,
  ): Promise<readonly CliCustomCommandInfo[]>;
  removeCommand(name: string): Promise<readonly CliCustomCommandInfo[]>;
}
