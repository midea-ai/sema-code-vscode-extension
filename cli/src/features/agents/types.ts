/**
 * CLI-owned Agents management types & service contract.
 * Free of `sema-core` imports.
 */

export type CliAgentScope = 'host' | 'user' | 'project' | 'builtin' | 'plugin';
export type CliAgentGroupScope = 'builtin' | 'project' | 'user' | 'plugin';

export interface CliAgentInfo {
  readonly name: string;
  readonly description: string;
  readonly tools: readonly string[] | '*';
  readonly model: string;
  readonly prompt: string;
  readonly locate?: CliAgentScope;
  readonly filePath?: string;
  readonly private?: boolean;
}

export interface CliCreateAgentInput {
  readonly name: string;
  readonly description: string;
  readonly tools: readonly string[] | '*';
  readonly model: string;
  readonly prompt: string;
  readonly locate: 'project' | 'user';
}

export interface AgentsManagementService {
  getAgentsInfo(refresh?: boolean): Promise<readonly CliAgentInfo[]>;
  addAgent(agent: CliCreateAgentInput): Promise<readonly CliAgentInfo[]>;
  removeAgent(name: string): Promise<readonly CliAgentInfo[]>;
}
