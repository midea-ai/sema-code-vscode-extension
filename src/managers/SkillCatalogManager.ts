/**
 * Skill 市场：扫描扩展自带的 resources/skills/ 内置资源清单，提供目录列表与安装 / 卸载（对齐 sema-core webui 的 ecosystem.ts，只做 skill）。
 *   - 本地目录形式 resources/skills/<id>/（含 SKILL.md，可选 card.json）：安装 = 整目录复制
 *   - 远程配置形式 resources/skills/<id>.json（card + source）：安装 = 复用 githubFetch 从 GitHub 拉取目标子目录
 *   - 安装目标：用户级 ~/.sema/skills/<id> 或项目级 <workspace>/.sema/skills/<id>；同名目录存在即视为已安装
 *   - card.defaultInstall 的技能在扩展激活时自动装到用户级，已处理 id 由调用方持久化（用户卸载后不再重装）；
 *     升级后首次激活按安装包覆盖用户级已有目录（见 syncDefaultSkills）
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SemaProcessWrapper } from '../core/semaProcessWrapper';
import { fetchGitHubDir, githubTreeUrl, parseGitHubSource, GitHubFetchStrategy, GitHubSource } from '../utils/githubFetch';

export type CatalogScope = 'project' | 'user';

/** 市场卡片（发给 webview） */
export interface CatalogSkill {
    id: string;
    name: string;
    description: string;
    category?: string;
    /** SKILL.md frontmatter 的 name（core 按它加载 / 禁用），可能与安装目录名 id 不同 */
    skillName: string;
    /** 远程资源：来源仓库（owner/name）及可跳转的 GitHub 页面地址 */
    repo?: string;
    repoUrl?: string;
    installedUser: boolean;
    installedProject: boolean;
}

interface Card { name?: string; description?: string; category?: string; order?: number; defaultInstall?: boolean }
interface SkillRes { id: string; card: Card; skillName: string; dir?: string; source?: GitHubSource; strategy?: GitHubFetchStrategy }

function readJson(file: string): any {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; }
}

/** SKILL.md frontmatter 兜底解析：card.json 缺失时取 name/description 当展示文案 */
function parseFrontmatter(file: string): Card {
    try {
        const m = fs.readFileSync(file, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
        if (!m) return {};
        const lines = m[1].split(/\r?\n/);
        const pick = (key: string) => {
            const idx = lines.findIndex(l => l.startsWith(`${key}:`));
            if (idx === -1) return undefined;
            const inline = lines[idx].slice(key.length + 1).trim();
            // 块标量：|（保留换行）或 >（折叠为空格），兼容 |- >- |+ >+ 变体
            if (/^[|>][+-]?$/.test(inline)) {
                const block: string[] = [];
                for (let i = idx + 1; i < lines.length; i++) {
                    if (lines[i].trim() === '') { block.push(''); continue; }
                    if (!/^\s/.test(lines[i])) break;
                    block.push(lines[i].trim());
                }
                while (block.length && !block[block.length - 1]) block.pop();
                return block.join(inline[0] === '>' ? ' ' : '\n') || undefined;
            }
            return inline.replace(/^["']|["']$/g, '') || undefined;
        };
        return { name: pick('name'), description: pick('description') };
    } catch { return {}; }
}

export class SkillCatalogManager {
    /** @param resourcesDir 扩展根目录下的 resources/（内含 skills/） */
    constructor(private readonly resourcesDir: string) {}

    private skillDir(scope: CatalogScope, id: string, workspaceRoot?: string): string {
        if (scope === 'project') {
            if (!workspaceRoot) throw new Error('No workspace folder is open');
            return path.join(workspaceRoot, '.sema', 'skills', id);
        }
        return path.join(SemaProcessWrapper.getSemaRootDir(), 'skills', id);
    }

    /** 扫描内置资源。id 取子目录名 / 文件名（无路径分隔符），install/uninstall 按 id 在扫描结果中找回，天然白名单 */
    private scan(): SkillRes[] {
        const out: SkillRes[] = [];
        const skillsRoot = path.join(this.resourcesDir, 'skills');
        if (!fs.existsSync(skillsRoot)) return out;
        for (const e of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
            if (e.isDirectory()) {
                const dir = path.join(skillsRoot, e.name);
                if (!fs.existsSync(path.join(dir, 'SKILL.md'))) continue;
                const fm = parseFrontmatter(path.join(dir, 'SKILL.md'));
                const card: Card = readJson(path.join(dir, 'card.json')) || fm;
                out.push({ id: e.name, dir, card, skillName: fm.name || e.name });
            } else if (e.isFile() && e.name.endsWith('.json')) {
                const conf = readJson(path.join(skillsRoot, e.name));
                const source = parseGitHubSource(conf?.source, 'HEAD');
                if (!source) continue;
                const skillName = (typeof conf.skillName === 'string' && conf.skillName.trim()) || source.path.split('/').pop() || '';
                const strategy: GitHubFetchStrategy = conf?.strategy === 'tree-first' ? 'tree-first' : 'tarball';
                out.push({ id: e.name.replace(/\.json$/, ''), card: conf.card || {}, source, strategy, skillName });
            }
        }
        // 组内展示顺序：card.order 小的在前（缺省排最后），同序按 id 字母序
        return out.sort((a, b) => ((a.card.order ?? Infinity) - (b.card.order ?? Infinity)) || a.id.localeCompare(b.id));
    }

    private find(id: string): SkillRes {
        const r = this.scan().find(x => x.id === id);
        if (!r) throw new Error(`Skill resource not found: ${id}`);
        return r;
    }

    listCatalog(workspaceRoot?: string): CatalogSkill[] {
        return this.scan().map(r => ({
            id: r.id,
            name: r.card.name || r.id,
            description: r.card.description || '',
            category: r.card.category,
            skillName: r.skillName,
            repo: r.source?.repo,
            repoUrl: r.source ? githubTreeUrl(r.source) : undefined,
            installedUser: fs.existsSync(this.skillDir('user', r.id)),
            installedProject: !!workspaceRoot && fs.existsSync(this.skillDir('project', r.id, workspaceRoot)),
        }));
    }

    /** 拉取远程技能：先在临时目录下载解压校验，成功后才替换目标目录（失败不留半截） */
    private async fetchRemoteSkill(r: SkillRes, dest: string): Promise<void> {
        const source = r.source!;
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sema-skill-'));
        try {
            const stageDir = path.join(tmp, 'stage');
            await fetchGitHubDir(source, stageDir, {
                strategy: r.strategy ?? 'tarball',
                maxTarballBytes: 100 * 1024 * 1024,
                selectFiles: (relFiles) => {
                    if (!relFiles.includes('SKILL.md')) {
                        throw new Error(`${source.path}/SKILL.md not found in package`);
                    }
                    return relFiles;
                },
            });
            fs.rmSync(dest, { recursive: true, force: true });
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.cpSync(stageDir, dest, { recursive: true });
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    }

    /** 安装；同名已存在且未确认覆盖时返回 needConfirm，由调用方二次确认后带 overwrite 重发 */
    async install(id: string, scope: CatalogScope, overwrite: boolean, workspaceRoot?: string): Promise<true | { needConfirm: true }> {
        const r = this.find(id);
        const dest = this.skillDir(scope, r.id, workspaceRoot);
        if (fs.existsSync(dest) && !overwrite) return { needConfirm: true };
        if (r.dir) {
            fs.rmSync(dest, { recursive: true, force: true });
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.cpSync(r.dir, dest, { recursive: true });
        } else {
            await this.fetchRemoteSkill(r, dest);
        }
        return true;
    }

    /** 卸载：删掉用户级与项目级（若有）的同名目录；返回 skillName 供调用方清理禁用残留 */
    uninstall(id: string, workspaceRoot?: string): string {
        const r = this.find(id);
        fs.rmSync(this.skillDir('user', r.id), { recursive: true, force: true });
        if (workspaceRoot) fs.rmSync(this.skillDir('project', r.id, workspaceRoot), { recursive: true, force: true });
        return r.skillName;
    }

    /**
     * 默认安装 / 升级同步：card.defaultInstall 的技能（对齐 webui ecosystem.syncDefaultSkills）。
     *   - 未处理过的 id：用户级没有同名目录就装（有则视为已处理，不覆盖）；下载失败的不计入，下次激活重试。
     *   - upgraded（升级后首次激活）：用户级已有目录的一律按安装包覆盖（用户卸载过的不重装）。
     * 返回 handled = 本轮处理完的新 id（调用方持久化，用户之后卸载也不再重装），
     * failed = 失败个数（升级同步有失败则调用方不落版本号，下次激活重试）。
     */
    async syncDefaultSkills(handled: string[], upgraded: boolean): Promise<{ handled: string[]; failed: number }> {
        const all = this.scan().filter(r => !!r.card.defaultInstall);
        let failed = 0;
        const done = await Promise.all(all.map(async r => {
            const exists = fs.existsSync(this.skillDir('user', r.id));
            const isNew = !handled.includes(r.id);
            try {
                if (isNew && !exists) await this.install(r.id, 'user', false);
                else if (upgraded && exists) await this.install(r.id, 'user', true);
                return isNew ? r.id : null;
            } catch (e) {
                failed++;
                console.error(`[skill-catalog] default skill ${r.id} ${exists ? 'upgrade' : 'install'} failed:`, (e as Error)?.message || e);
                return null;
            }
        }));
        return { handled: done.filter((x): x is string => !!x), failed };
    }
}
