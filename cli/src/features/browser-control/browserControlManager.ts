import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadCliConfig, saveCliConfig } from '../../config/cliConfig.js';
import { resolveBuiltinResourcesDir } from '../builtin-resources/syncBuiltinSkills.js';
import type {
  CliMcpServerConfig,
  CliMcpServerInfo,
  McpManagementService,
} from '../mcp/types.js';
import type { CliSkillInfo, SkillsManagementService } from '../skills/types.js';
import type { BrowserControlService, BrowserControlStatus } from './types.js';

export const BROWSER_SKILL_NAME = 'chrome-use';
export const BROWSER_MCP_NAME = 'chrome';

export interface BrowserControlManagerOptions {
  readonly semaRootDir: string;
  readonly mcpService: Pick<
    McpManagementService,
    'getMCPServerInfo' | 'addMCPServer' | 'removeMCPServer'
  >;
  readonly skillsService: Pick<
    SkillsManagementService,
    'getSkillsInfo' | 'removeSkill'
  >;
  readonly resourcesDir?: string;
}

/**
 * Manages the Chrome browser control toggle:
 * - Enable: installs user-level `chrome-use` skill + user-level `chrome` MCP server, then persists `enableBrowserControl: true`.
 * - Disable: removes user-level `chrome` MCP + user-level `chrome-use` skill (project-level configs untouched), then persists `enableBrowserControl: false`.
 * - Serialized via a promise chain to avoid cache races on rapid toggling.
 */
export class BrowserControlManager implements BrowserControlService {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly semaRootDir: string;
  private readonly mcpService: BrowserControlManagerOptions['mcpService'];
  private readonly skillsService: BrowserControlManagerOptions['skillsService'];
  private readonly resourcesDirOverride?: string;

  constructor(options: BrowserControlManagerOptions) {
    this.semaRootDir = options.semaRootDir;
    this.mcpService = options.mcpService;
    this.skillsService = options.skillsService;
    this.resourcesDirOverride = options.resourcesDir;
  }

  private get assetsDir(): string {
    const base = this.resourcesDirOverride ?? resolveBuiltinResourcesDir();
    if (!base) {
      throw new Error('Built-in resources directory not found');
    }
    return join(base, 'chrome');
  }

  private get userSkillDir(): string {
    return join(this.semaRootDir, 'skills', BROWSER_SKILL_NAME);
  }

  private findUserMcp(
    servers: readonly CliMcpServerInfo[],
  ): CliMcpServerInfo | undefined {
    return servers.find(
      (s) =>
        s.config.name === BROWSER_MCP_NAME &&
        (s.scope ?? s.config.scope) === 'user',
    );
  }

  private findUserSkill(
    skills: readonly CliSkillInfo[],
  ): CliSkillInfo | undefined {
    return skills.find(
      (s) => s.name === BROWSER_SKILL_NAME && s.locate === 'user',
    );
  }

  private copySkill(): void {
    const srcDir = join(this.assetsDir, 'skills', BROWSER_SKILL_NAME);
    if (!existsSync(join(srcDir, 'SKILL.md'))) {
      throw new Error(`Missing chrome-use skill asset at ${srcDir}`);
    }
    rmSync(this.userSkillDir, { recursive: true, force: true });
    mkdirSync(dirname(this.userSkillDir), { recursive: true });
    cpSync(srcDir, this.userSkillDir, { recursive: true });
  }

  private async addMcpFromTemplate(): Promise<void> {
    const mcpTemplatePath = join(this.assetsDir, 'mcp.json');
    const raw = JSON.parse(readFileSync(mcpTemplatePath, 'utf8')) as {
      mcpServers?: Record<string, Omit<CliMcpServerConfig, 'name' | 'scope'>>;
    };
    const entry = raw?.mcpServers?.[BROWSER_MCP_NAME];
    if (!entry) {
      throw new Error(`chrome/mcp.json is missing mcpServers.${BROWSER_MCP_NAME}`);
    }
    const config: CliMcpServerConfig = {
      ...entry,
      name: BROWSER_MCP_NAME,
      scope: 'user',
    };
    await this.mcpService.addMCPServer(config);
  }

  public async getStatus(): Promise<BrowserControlStatus> {
    const config = loadCliConfig(this.semaRootDir);
    const [servers, skills] = await Promise.all([
      this.mcpService.getMCPServerInfo(),
      this.skillsService.getSkillsInfo(false),
    ]);
    const mcp = this.findUserMcp(servers);
    const skillOnDisk = existsSync(join(this.userSkillDir, 'SKILL.md'));
    const skill = this.findUserSkill(skills);
    const mcpInstalled = Boolean(mcp);
    const skillInstalled = Boolean(skill) || skillOnDisk;

    return {
      configEnabled: config.enableBrowserControl,
      enabled: mcpInstalled && skillInstalled,
      mcpInstalled,
      mcpConnectStatus: mcp?.connectStatus,
      mcpError: mcp?.error,
      skillInstalled,
      skillPath: this.userSkillDir,
    };
  }

  public setEnabled(enabled: boolean): Promise<BrowserControlStatus> {
    const run = () => (enabled ? this.enable() : this.disable());
    const task = this.chain.then(run, run);
    this.chain = task.catch(() => undefined);
    return task;
  }

  private async enable(): Promise<BrowserControlStatus> {
    if (!existsSync(join(this.userSkillDir, 'SKILL.md'))) {
      this.copySkill();
    }
    await this.skillsService.getSkillsInfo(true);
    const servers = await this.mcpService.getMCPServerInfo();
    if (!this.findUserMcp(servers)) {
      await this.addMcpFromTemplate();
    }
    saveCliConfig(this.semaRootDir, { enableBrowserControl: true });
    return this.getStatus();
  }

  private async disable(): Promise<BrowserControlStatus> {
    const servers = await this.mcpService.getMCPServerInfo();
    if (this.findUserMcp(servers)) {
      await this.mcpService.removeMCPServer(BROWSER_MCP_NAME);
    }
    const skills = await this.skillsService.getSkillsInfo(false);
    if (this.findUserSkill(skills)) {
      await this.skillsService.removeSkill(BROWSER_SKILL_NAME);
    } else if (existsSync(this.userSkillDir)) {
      rmSync(this.userSkillDir, { recursive: true, force: true });
      await this.skillsService.getSkillsInfo(true);
    }
    saveCliConfig(this.semaRootDir, { enableBrowserControl: false });
    return this.getStatus();
  }
}
