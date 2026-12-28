/**
 * CLI-owned MCP management types & service contract.
 * Free of `sema-core` imports.
 */

export type CliMcpTransport = 'stdio' | 'sse' | 'http';
export type CliMcpScope = 'local' | 'project' | 'user' | 'plugin' | 'host';
export type CliMcpGroupScope = 'builtin' | 'project' | 'user' | 'plugin';
export type CliMcpServerStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error';

export interface CliMcpToolInfo {
  readonly name: string;
  readonly description?: string;
}

export interface CliMcpServerConfig {
  readonly name: string;
  readonly transport: CliMcpTransport;
  readonly description?: string;
  readonly enabled?: boolean;
  readonly useTools?: readonly string[] | null;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly scope: CliMcpScope;
}

export interface CliMcpServerInfo {
  readonly config: CliMcpServerConfig;
  readonly connectStatus: CliMcpServerStatus;
  readonly tools: readonly CliMcpToolInfo[];
  readonly connectedAt?: number;
  readonly status: boolean;
  readonly error?: string;
  readonly scope?: CliMcpScope;
  readonly filePath?: string;
}

export interface McpManagementService {
  getMCPServerInfo(): Promise<readonly CliMcpServerInfo[]>;
  refreshMCPServerInfo(): Promise<readonly CliMcpServerInfo[]>;
  addMCPServer(config: CliMcpServerConfig): Promise<readonly CliMcpServerInfo[]>;
  removeMCPServer(name: string): Promise<readonly CliMcpServerInfo[]>;
  reconnectMCPServer(name: string): Promise<readonly CliMcpServerInfo[]>;
  enableMCPServer(name: string): Promise<readonly CliMcpServerInfo[]>;
  disableMCPServer(name: string): Promise<readonly CliMcpServerInfo[]>;
  updateMCPUseTools(
    name: string,
    toolNames: readonly string[] | null,
  ): Promise<readonly CliMcpServerInfo[]>;
  onMCPServerStatus?(
    listener: (info: CliMcpServerInfo) => void,
  ): () => void;
}
