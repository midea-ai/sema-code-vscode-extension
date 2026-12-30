import type { CliMcpServerStatus } from '../mcp/types.js';

export interface BrowserControlStatus {
  /** Persisted config flag (`enableBrowserControl` in ~/.sema/cli/config.json). */
  readonly configEnabled: boolean;
  /** True when both user-level `chrome` MCP and user-level `chrome-use` skill are installed. */
  readonly enabled: boolean;
  /** True when user-level `chrome` MCP server is configured. */
  readonly mcpInstalled: boolean;
  readonly mcpConnectStatus?: CliMcpServerStatus;
  readonly mcpError?: string;
  /** True when user-level `chrome-use` skill exists (and is registered). */
  readonly skillInstalled: boolean;
  readonly skillPath: string;
}

export interface BrowserControlService {
  getStatus(): Promise<BrowserControlStatus>;
  setEnabled(enabled: boolean): Promise<BrowserControlStatus>;
}
