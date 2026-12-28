import type { CliMcpServerConfig } from '../mcp/types.js';

export type ImportSource = 'claude' | 'codex' | 'cursor';
export type ImportCategory =
  | 'mcp'
  | 'skill'
  | 'agent'
  | 'command'
  | 'hook'
  | 'rule'
  | 'memory';
export type ImportScope = 'project' | 'user';

export const IMPORT_SOURCES: readonly ImportSource[] = [
  'claude',
  'codex',
  'cursor',
];

export const IMPORT_CATEGORIES: readonly ImportCategory[] = [
  'mcp',
  'skill',
  'agent',
  'command',
  'hook',
  'rule',
  'memory',
];

export const SOURCE_LABELS: Readonly<Record<ImportSource, string>> = {
  claude: 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
};

export const CATEGORY_LABELS: Readonly<Record<ImportCategory, string>> = {
  mcp: 'MCP',
  skill: 'Skills',
  agent: 'Agents',
  command: 'Commands',
  hook: 'Hooks',
  rule: 'Rules',
  memory: 'Memory',
};

export interface ImportFs {
  exists(path: string): Promise<boolean>;
  readFile(path: string): Promise<string>;
  readDir(path: string): Promise<{ name: string; isDir: boolean }[]>;
  writeFile(path: string, content: string): Promise<void>;
  copyDir(src: string, dst: string): Promise<void>;
}

export interface ImportRoots {
  readonly home: string;
  readonly semaRoot: string;
  readonly project?: string;
  readonly sep: string;
}

export interface ImportCore {
  addMCPServer(config: CliMcpServerConfig): Promise<unknown>;
  getMCPServerInfo(): Promise<readonly { config?: { name?: string }; name?: string }[]>;
  getSkillsInfo(refresh?: boolean): Promise<unknown>;
  getAgentsInfo(refresh?: boolean): Promise<unknown>;
  getCommandsInfo(refresh?: boolean): Promise<unknown>;
  getHooksInfo(refresh?: boolean): Promise<unknown>;
  getRuleInfo(refresh?: boolean): Promise<unknown>;
  getMemoryInfo(refresh?: boolean): Promise<unknown>;
}

export type ImportPayload =
  | { kind: 'copy'; src: string; dst: string; dir: boolean }
  | { kind: 'mcp'; config: Omit<CliMcpServerConfig, 'scope'> }
  | {
      kind: 'hook';
      event: string;
      matcher?: string;
      command: string;
      timeout?: number;
      dstFile: string;
    };

export interface ImportItem {
  readonly id: string;
  readonly category: ImportCategory;
  readonly scope: ImportScope;
  readonly name: string;
  readonly detail?: string;
  sourcePath: string;
  exists: boolean;
  readonly payload: ImportPayload;
}

export interface CategoryPreview {
  readonly category: ImportCategory;
  sourcePaths: { path: string; scope: ImportScope }[];
  items: ImportItem[];
}

export interface ImportPreview {
  readonly source: ImportSource;
  readonly hasProject: boolean;
  readonly categories: CategoryPreview[];
}

export interface SourceStatus {
  readonly source: ImportSource;
  readonly detected: boolean;
}

export interface ImportResult {
  imported: number;
  skipped: number;
  failed: number;
}
