/**
 * Design 市场（仓库包维度）：扫描扩展自带的 resources/designs/*.json，每个 JSON 对应一个 GitHub 仓库资源集合卡片。
 *   - 统一数据驱动：支持任意 GitHub 仓库（open-design、awesome-design-md、awesome-design-skills 等），不做仓库特判。
 *   - 复用 githubFetch：默认 tree-first（优先本机 git blobless sparse-checkout，不可用/失败降级 Trees API + raw，限流/截断回退 codeload tar.gz），
 *     小仓库可在 JSON 中声明 strategy: "tarball" 直接整包下载并只解压目标文件：
 *       system -> 仅拉 <path>/<subId>/DESIGN.md（跳过多语言/预览/源码等无关文件）
 *       skill  -> 拉取含 SKILL.md 的 <path>/<subId>/** 整个技能目录
 *   - 防冲突与可干净卸载：
 *       安装记录落 ~/.sema/designs/.hub-installed.json（记录每个包实际写入的 <subId> 列表）；
 *       若目标 <subId> 已被其他仓库或用户自建占用，默认跳过不覆盖；卸载时仅删除本包拥有的目录。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SemaProcessWrapper } from '../core/semaProcessWrapper';
import { fetchGitHubDir, githubTreeUrl, parseGitHubSource, GitHubFetchStrategy, GitHubSource } from '../utils/githubFetch';

export type DesignResourceKind = 'system' | 'skill';

/** 市场卡片（发给 webview，每张卡片代表一个 GitHub 仓库集合） */
export interface CatalogDesignItem {
    id: string;
    kind: DesignResourceKind;
    name: string;
    subtitle?: string;
    description: string;
    repo: string;
    subPath: string;
    repoUrl: string;
    installed: boolean;
    installedCount: number;
    /** 自动一并安装的依赖包名称（来自资源 JSON 的 requires） */
    requires?: string[];
    /** 自动一并安装的依赖包 id，供前端同步展示安装中状态 */
    requiresIds?: string[];
}

interface PackCard {
    name?: string;
    subtitle?: string;
    description?: string;
    order?: number;
}

interface DesignPack {
    id: string;
    kind: DesignResourceKind;
    card: PackCard;
    requires: string[];
    strategy: GitHubFetchStrategy;
    source: GitHubSource;
}

interface InstalledPackRecord {
    kind: DesignResourceKind;
    repo: string;
    ref: string;
    items: string[];
    installedAt: number;
}

type InstalledStateMap = Record<string, InstalledPackRecord>;

/** 同一个包并发安装去重，避免重复点击或依赖联动同时写入同一目录与 .hub-installed.json */
const inflightPacks = new Map<string, Promise<{ installedCount: number } | { needConfirm: true }>>();

function readJson(file: string): any {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; }
}

function isValidSubId(id: string): boolean {
    return /^[a-zA-Z0-9._-]+$/.test(id) && id !== '.' && id !== '..' && !id.startsWith('_');
}

function entryFileOf(kind: DesignResourceKind): string {
    return kind === 'system' ? 'DESIGN.md' : 'SKILL.md';
}

/** 从 source.path 下的相对路径集合中筛选出目标子项：{ subId -> 相对路径列表 } */
function selectSubItems(relFiles: string[], kind: DesignResourceKind): Map<string, string[]> {
    const bySub = new Map<string, string[]>();
    const hasEntry = new Set<string>();
    const entryFile = entryFileOf(kind);

    for (const fullRel of relFiles) {
        const slash = fullRel.indexOf('/');
        if (slash === -1) continue;
        const subId = fullRel.slice(0, slash);
        const relFile = fullRel.slice(slash + 1);
        if (!isValidSubId(subId) || !relFile || relFile.includes('..') || relFile.includes('\\')) continue;

        if (kind === 'system') {
            if (relFile === entryFile) {
                bySub.set(subId, [relFile]);
                hasEntry.add(subId);
            }
        } else {
            const list = bySub.get(subId) || [];
            list.push(relFile);
            bySub.set(subId, list);
            if (relFile === entryFile) hasEntry.add(subId);
        }
    }

    for (const subId of [...bySub.keys()]) {
        if (!hasEntry.has(subId)) bySub.delete(subId);
    }
    return bySub;
}

export class DesignCatalogManager {
    /** @param resourcesDir 扩展根目录下的 resources/（内含 designs/） */
    constructor(private readonly resourcesDir: string) {}

    private designsRootDir(): string {
        return path.join(SemaProcessWrapper.getSemaRootDir(), 'designs');
    }

    private kindRootDir(kind: DesignResourceKind): string {
        return path.join(this.designsRootDir(), kind === 'system' ? 'design-systems' : 'skills');
    }

    private stateFilePath(): string {
        return path.join(this.designsRootDir(), '.hub-installed.json');
    }

    private readState(): InstalledStateMap {
        const raw = readJson(this.stateFilePath());
        return raw && typeof raw === 'object' ? raw : {};
    }

    private writeState(state: InstalledStateMap): void {
        const file = this.stateFilePath();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(state, null, 2), 'utf8');
    }

    /** 统计该包记录里仍存在于磁盘上的目录 */
    private existingItemsOf(pack: DesignPack, state: InstalledStateMap): string[] {
        const rec = state[pack.id];
        if (!rec || !Array.isArray(rec.items)) return [];
        const base = this.kindRootDir(pack.kind);
        const entryFile = entryFileOf(pack.kind);
        return rec.items.filter(subId => isValidSubId(subId) && fs.existsSync(path.join(base, subId, entryFile)));
    }

    /** 扫描 resources/designs/*.json，每个文件对应一张市场卡片 */
    private scan(): DesignPack[] {
        const out: DesignPack[] = [];
        const designsDir = path.join(this.resourcesDir, 'designs');
        if (!fs.existsSync(designsDir)) return out;

        for (const e of fs.readdirSync(designsDir, { withFileTypes: true })) {
            if (!e.isFile() || !e.name.endsWith('.json')) continue;
            const conf = readJson(path.join(designsDir, e.name));
            const kind: DesignResourceKind | null = conf?.kind === 'system' || conf?.kind === 'skill' ? conf.kind : null;
            const source = parseGitHubSource(conf?.source, 'main');
            if (!kind || !source) continue;
            const requires = Array.isArray(conf?.requires) ? conf.requires.filter((x: any) => typeof x === 'string') : [];
            const strategy: GitHubFetchStrategy = conf?.strategy === 'tarball' ? 'tarball' : 'tree-first';
            out.push({
                id: e.name.replace(/\.json$/, ''),
                kind,
                card: conf.card || {},
                requires,
                strategy,
                source,
            });
        }
        // requires 仅保留指向已声明资源包且非自身的 id，避免无效依赖
        const ids = new Set(out.map(p => p.id));
        for (const p of out) p.requires = p.requires.filter(id => id !== p.id && ids.has(id));
        return out.sort((a, b) => ((a.card.order ?? Infinity) - (b.card.order ?? Infinity)) || a.id.localeCompare(b.id));
    }

    /** 收集 pack 的依赖包 id（传递闭包，已去重且不含自身） */
    private resolveRequires(pack: DesignPack, packs: DesignPack[]): string[] {
        const byId = new Map(packs.map(p => [p.id, p]));
        const seen = new Set<string>();
        const queue = [...pack.requires];
        while (queue.length > 0) {
            const id = queue.shift()!;
            if (id === pack.id || seen.has(id)) continue;
            const dep = byId.get(id);
            if (!dep) continue;
            seen.add(id);
            queue.push(...dep.requires);
        }
        return [...seen];
    }

    private find(id: string): DesignPack {
        const pack = this.scan().find(x => x.id === id);
        if (!pack) throw new Error(`Design pack not found: ${id}`);
        return pack;
    }

    listCatalog(): CatalogDesignItem[] {
        const state = this.readState();
        const packs = this.scan();
        const nameOf = new Map(packs.map(p => [p.id, p.card.name || p.id]));
        return packs.map(pack => {
            const existing = this.existingItemsOf(pack, state);
            return {
                id: pack.id,
                kind: pack.kind,
                name: pack.card.name || pack.id,
                subtitle: pack.card.subtitle,
                description: pack.card.description || '',
                repo: pack.source.repo,
                subPath: pack.source.path,
                repoUrl: githubTreeUrl(pack.source),
                installed: existing.length > 0,
                installedCount: existing.length,
                requires: pack.requires.map(id => nameOf.get(id) || id),
                requiresIds: pack.requires,
            };
        });
    }

    /** 按包策略拉取（默认 tree-first，小仓库可在 JSON 中声明 strategy: "tarball" 一次下完） */
    private async stagePackToTemp(pack: DesignPack, tmpDir: string): Promise<string[]> {
        let subIds: string[] = [];
        const sparsePatterns = pack.kind === 'system'
            ? [`/${pack.source.path}/*/DESIGN.md`]
            : [`/${pack.source.path}/`];
        await fetchGitHubDir(pack.source, tmpDir, {
            strategy: pack.strategy,
            sparsePatterns,
            selectFiles: (relFiles) => {
                const selected = selectSubItems(relFiles, pack.kind);
                if (selected.size === 0) {
                    throw new Error(`No valid ${entryFileOf(pack.kind)} found under ${pack.source.repo}/${pack.source.path}`);
                }
                subIds = [...selected.keys()].sort((a, b) => a.localeCompare(b));
                const picked: string[] = [];
                for (const [subId, files] of selected) {
                    for (const f of files) picked.push(`${subId}/${f}`);
                }
                return picked;
            },
        });
        return subIds;
    }

    /** 安装单个仓库包（按 pack.id 去重并发安装）；若本包已安装且未确认覆盖则返回 needConfirm。跨包/用户自建同名目录默认跳过不覆盖。 */
    private installPack(pack: DesignPack, overwrite: boolean): Promise<{ installedCount: number } | { needConfirm: true }> {
        const existing = inflightPacks.get(pack.id);
        if (existing) return existing;
        const task = this.installPackImpl(pack, overwrite);
        inflightPacks.set(pack.id, task);
        const clean = () => { inflightPacks.delete(pack.id); };
        task.then(clean, clean);
        return task;
    }

    private async installPackImpl(pack: DesignPack, overwrite: boolean): Promise<{ installedCount: number } | { needConfirm: true }> {
        const initialState = this.readState();
        if (this.existingItemsOf(pack, initialState).length > 0 && !overwrite) return { needConfirm: true };

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sema-design-pack-'));
        try {
            const stagedSubIds = await this.stagePackToTemp(pack, tmpDir);

            // 异步下载结束后重新读取最新状态，避免并发安装多个仓库包时用旧 state 互相覆盖 .hub-installed.json
            const latestState = this.readState();
            const prevOwned = new Set(this.existingItemsOf(pack, latestState));
            const otherOwned = new Set<string>();
            for (const [otherId, rec] of Object.entries(latestState)) {
                if (otherId === pack.id || rec?.kind !== pack.kind || !Array.isArray(rec.items)) continue;
                for (const item of rec.items) otherOwned.add(item);
            }

            const destRoot = this.kindRootDir(pack.kind);
            fs.mkdirSync(destRoot, { recursive: true });

            // 若非覆盖安装且本包全部非他包项都已在磁盘存在（例如记录文件曾丢失），提示确认覆盖以恢复归属
            if (!overwrite && prevOwned.size === 0) {
                const eligible = stagedSubIds.filter(subId => !otherOwned.has(subId));
                const hasFresh = eligible.some(subId => !fs.existsSync(path.join(destRoot, subId)));
                if (eligible.length > 0 && !hasFresh) return { needConfirm: true };
            }

            const nextOwned: string[] = [];
            for (const subId of stagedSubIds) {
                if (otherOwned.has(subId)) continue;
                const dest = path.join(destRoot, subId);
                // 首次安装时，若同名目录已被用户自建占用则跳过；显式确认覆盖或本包原本拥有的则替换
                if (fs.existsSync(dest) && !prevOwned.has(subId) && !overwrite) continue;
                fs.rmSync(dest, { recursive: true, force: true });
                fs.cpSync(path.join(tmpDir, subId), dest, { recursive: true });
                nextOwned.push(subId);
            }

            if (nextOwned.length === 0) {
                throw new Error(`All ${stagedSubIds.length} items from ${pack.source.repo}/${pack.source.path} already exist in other installed packs`);
            }

            // 覆盖重装时，若上游已移除某些旧子项，一并清理
            for (const oldId of prevOwned) {
                if (!nextOwned.includes(oldId)) {
                    fs.rmSync(path.join(destRoot, oldId), { recursive: true, force: true });
                }
            }

            latestState[pack.id] = {
                kind: pack.kind,
                repo: pack.source.repo,
                ref: pack.source.ref,
                items: nextOwned,
                installedAt: Date.now(),
            };
            this.writeState(latestState);
            return { installedCount: nextOwned.length };
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    }

    /**
     * 安装仓库包；若本包已安装且未确认覆盖则返回 needConfirm。
     * 主包与未安装的依赖包并行拉取（同仓共享 Trees API 缓存，缩短联动安装耗时），目标目录被占用时跳过不覆盖。
     */
    async install(id: string, overwrite: boolean): Promise<{ kind: DesignResourceKind; installedCount: number; installedKinds: DesignResourceKind[] } | { needConfirm: true }> {
        const packs = this.scan();
        const pack = packs.find(x => x.id === id);
        if (!pack) throw new Error(`Design pack not found: ${id}`);

        const initialState = this.readState();
        if (this.existingItemsOf(pack, initialState).length > 0 && !overwrite) return { needConfirm: true };

        const deps = this.resolveRequires(pack, packs)
            .map(depId => packs.find(x => x.id === depId))
            .filter((dep): dep is DesignPack => !!dep && this.existingItemsOf(dep, initialState).length === 0);

        const [main, ...depResults] = await Promise.all([
            this.installPack(pack, overwrite),
            ...deps.map(dep => this.installPack(dep, false)),
        ]);
        if ('needConfirm' in main) return main;

        const installedKinds: DesignResourceKind[] = [pack.kind];
        depResults.forEach((r, i) => {
            if (!('needConfirm' in r) && !installedKinds.includes(deps[i].kind)) {
                installedKinds.push(deps[i].kind);
            }
        });
        return { kind: pack.kind, installedCount: main.installedCount, installedKinds };
    }

    /** 卸载：仅删除本包记录拥有的子目录，不影响其他仓库或用户自建目录 */
    uninstall(id: string): DesignResourceKind {
        const pack = this.find(id);
        const state = this.readState();
        const owned = this.existingItemsOf(pack, state);
        const destRoot = this.kindRootDir(pack.kind);
        for (const subId of owned) {
            fs.rmSync(path.join(destRoot, subId), { recursive: true, force: true });
        }
        delete state[pack.id];
        this.writeState(state);
        return pack.kind;
    }
}
