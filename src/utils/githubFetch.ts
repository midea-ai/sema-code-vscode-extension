/**
 * GitHub 仓库远程目录拉取公共模块：供 SkillHub、DesignHub 复用（对齐 sema-core/webui githubFetch.ts）。
 *   - 统一来源解析（repo / ref / path 校验与 URL 构造）
 *   - 支持两种拉取策略：
 *       tarball    -> 优先走 codeload tar.gz + 系统 tar 只解压目标子路径；系统 tar 不可用或执行失败时自动降级 codeload zip + 进程内 AdmZip 解压
 *       tree-first -> 优先本机 git (>= 2.22) 浅克隆 + blobless sparse-checkout，不可用或失败时降级 GitHub Git Trees API + raw 并发精准下载，
 *                     遇 403/429 限流或 tree 截断时自动回退 tarball（含 zip 进程内降级）
 *   - 仅负责把目标普通文件（拒绝符号链接）安全落盘到调用方指定的临时 staging 目录，不介入上层的安装状态、冲突与落盘策略。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as https from 'https';
import * as http from 'http';
import * as zlib from 'zlib';
import { execFile } from 'child_process';
import { promisify } from 'util';
import AdmZip from 'adm-zip';

const execFileP = promisify(execFile);

/** GitHub 仓库远程目录来源 */
export interface GitHubSource {
    repo: string;
    ref: string;
    path: string;
}

export type GitHubFetchStrategy = 'tarball' | 'tree-first';

export interface FetchGitHubDirOptions {
    /** 拉取策略：tarball 直走压缩包；tree-first 优先 git sparse-checkout / Trees API + raw，限流或截断回退压缩包 */
    strategy: GitHubFetchStrategy;
    /**
     * 文件筛选/校验回调：接收相对于 source.path 的文件路径列表（POSIX 分隔符），返回需要落盘的子集。
     * 省略时拉取 source.path 下全部文件；若校验不通过可直接抛错。
     */
    selectFiles?: (relFiles: string[]) => string[];
    /** tarball 大小上限（默认 150MB） */
    maxTarballBytes?: number;
    /** 单文件/Tree API 响应大小上限（默认 10MB） */
    maxFileBytes?: number;
    /** raw 并发下载数（默认 24） */
    concurrency?: number;
    /** git sparse-checkout 过滤规则（相对于仓库根）；省略时拉取 /<source.path>/ */
    sparsePatterns?: string[];
    /** tree-first 模式下本机有 git 时是否优先走 git sparse-checkout（默认 true） */
    preferGit?: boolean;
}

const DEFAULT_FILE_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_TARBALL_MAX_BYTES = 150 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const TARBALL_TIMEOUT_MS = 60_000;
const TARBALL_MAX_TOTAL_MS = 300_000;
const GIT_FETCH_TIMEOUT_MS = 45_000;
const GIT_CHECKOUT_TIMEOUT_MS = 60_000;
const DEFAULT_CONCURRENCY = 24;
const MAX_REDIRECTS = 5;
const RAW_FILE_RETRIES = 3;
const TREE_API_RETRIES = 2;
const TARBALL_RETRIES = 1;
const TREE_CACHE_TTL_MS = 5 * 60 * 1000;
const TREE_CACHE_MAX_ENTRIES = 20;

const TIMEOUT_ERROR_MSG = 'Download timed out, check your network and retry';
const TOO_LARGE_ERROR_MSG = 'Package too large';

const RETRYABLE_NET_CODES = new Set([
    'ECONNRESET',
    'ETIMEDOUT',
    'EPIPE',
    'EAI_AGAIN',
    'ENOTFOUND',
    'ECONNREFUSED',
    'ERR_SOCKET_CLOSED',
    'UND_ERR_CONNECT_TIMEOUT',
]);

const keepAliveAgent = new https.Agent({ keepAlive: true, maxSockets: DEFAULT_CONCURRENCY });

/** 进行中的压缩包下载（tar.gz / zip）：同仓库同 ref 同格式的并行安装共享一次下载 */
const inflightArchives = new Map<string, Promise<Buffer>>();
/** 进行中与短时缓存的 Trees API 响应：同仓库同 ref（如主包 + 依赖包）避免重复拉取 */
const inflightTrees = new Map<string, Promise<any | null>>();
const treeCache = new Map<string, { data: any; expiresAt: number }>();

let gitAvailablePromise: Promise<boolean> | null = null;
let tarAvailablePromise: Promise<boolean> | null = null;

/** 检测本机是否安装支持 --filter=blob:none 的 git（>= 2.22） */
function hasGit(): Promise<boolean> {
    if (!gitAvailablePromise) {
        gitAvailablePromise = execFileP('git', ['--version'], { timeout: 3000 })
            .then(({ stdout }) => {
                const m = stdout.match(/(\d+)\.(\d+)/);
                if (!m) return false;
                const major = Number(m[1]), minor = Number(m[2]);
                return major > 2 || (major === 2 && minor >= 22);
            })
            .catch(() => false);
    }
    return gitAvailablePromise;
}

/** 检测本机 PATH 中是否存在可执行 tar 命令 */
function hasTar(): Promise<boolean> {
    if (!tarAvailablePromise) {
        tarAvailablePromise = execFileP('tar', ['--version'], { timeout: 3000 })
            .then(() => true)
            .catch(() => false);
    }
    return tarAvailablePromise;
}

export class HttpStatusError extends Error {
    constructor(public readonly statusCode: number, url: string) {
        super(`HTTP ${statusCode} (${url})`);
    }
}

export function encodePathSegments(relPath: string): string {
    return relPath.split('/').map(encodeURIComponent).join('/');
}

/** 校验并规范化 GitHub 远程来源（杜绝路径穿越）；ref 缺省时使用 defaultRef */
export function parseGitHubSource(v: any, defaultRef = 'HEAD'): GitHubSource | null {
    if (!/^[\w.-]+\/[\w.-]+$/.test(v?.repo || '')) return null;
    const ref = v?.ref == null || v.ref === '' ? defaultRef : v.ref;
    if (typeof ref !== 'string' || !/^[\w./-]+$/.test(ref)) return null;
    if (typeof v?.path !== 'string' || !v.path || v.path.includes('..')) return null;
    const normalized = v.path.replace(/^\/+|\/+$/g, '');
    if (!normalized) return null;
    return { repo: v.repo, ref, path: normalized };
}

/** 构造 GitHub 仓库子目录浏览链接 */
export function githubTreeUrl(source: GitHubSource): string {
    return `https://github.com/${source.repo}/tree/${encodePathSegments(source.ref)}/${encodePathSegments(source.path)}`;
}

function isRetryableError(err: any): boolean {
    if (!err) return false;
    if (err instanceof HttpStatusError) {
        return err.statusCode === 429 || err.statusCode >= 500;
    }
    if (err?.message === TIMEOUT_ERROR_MSG) return true;
    if (typeof err?.code === 'string' && RETRYABLE_NET_CODES.has(err.code)) return true;
    if (typeof err?.message === 'string' && /socket hang up|ECONNRESET|ETIMEDOUT|EAI_AGAIN/i.test(err.message)) return true;
    return false;
}

async function withRetry<T>(fn: () => Promise<T>, retries: number, baseDelayMs: number): Promise<T> {
    let lastErr: any;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            return await fn();
        } catch (err) {
            lastErr = err;
            if (attempt >= retries || !isRetryableError(err)) throw err;
            const delay = baseDelayMs * (1 << attempt) + Math.floor(Math.random() * 250);
            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }
    throw lastErr;
}

function decodeBody(buf: Buffer, contentEncoding: string | string[] | undefined, maxBytes: number): Buffer {
    const enc = (Array.isArray(contentEncoding) ? contentEncoding[0] : contentEncoding || '').toLowerCase().trim();
    let out = buf;
    if (enc === 'gzip' || enc === 'x-gzip') out = zlib.gunzipSync(buf);
    else if (enc === 'deflate') out = zlib.inflateSync(buf);
    if (out.length > maxBytes) throw new Error(TOO_LARGE_ERROR_MSG);
    return out;
}

function httpGetBuffer(
    url: string,
    opts: { maxBytes: number; timeoutMs: number; maxTotalMs?: number; redirects?: number; acceptGzip?: boolean },
): Promise<Buffer> {
    const redirects = opts.redirects ?? 0;
    return new Promise<Buffer>((resolve, reject) => {
        let settled = false;
        let req: http.ClientRequest | null = null;
        let idleTimer: ReturnType<typeof setTimeout> | null = null;
        let totalTimer: ReturnType<typeof setTimeout> | null = null;
        const clearTimers = () => {
            if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
            if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
        };
        const done = (err?: Error, buf?: Buffer) => {
            if (settled) return;
            settled = true;
            clearTimers();
            if (err) reject(err); else resolve(buf!);
        };
        const onTimeout = () => {
            req?.destroy();
            done(new Error(TIMEOUT_ERROR_MSG));
        };
        const resetIdleTimer = () => {
            if (idleTimer) clearTimeout(idleTimer);
            idleTimer = setTimeout(onTimeout, opts.timeoutMs);
        };
        resetIdleTimer();
        if (opts.maxTotalMs && opts.maxTotalMs > opts.timeoutMs) {
            totalTimer = setTimeout(onTimeout, opts.maxTotalMs);
        }

        const isHttps = url.startsWith('https');
        const mod = isHttps ? https : http;
        const headers: Record<string, string> = { 'User-Agent': 'sema-vscode' };
        if (opts.acceptGzip !== false) headers['Accept-Encoding'] = 'gzip';
        req = (mod as typeof https).get(
            url,
            { headers, agent: isHttps ? keepAliveAgent : undefined },
            (res) => {
                if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                    res.resume();
                    if (redirects >= MAX_REDIRECTS) { done(new Error('Too many redirects')); return; }
                    const nextUrl = new URL(res.headers.location, url).toString();
                    clearTimers();
                    settled = true;
                    httpGetBuffer(nextUrl, { ...opts, redirects: redirects + 1 }).then(resolve, reject);
                    return;
                }
                if (res.statusCode !== 200) {
                    res.resume();
                    done(new HttpStatusError(res.statusCode || 0, url));
                    return;
                }
                const chunks: Buffer[] = [];
                let size = 0;
                res.on('data', (c: Buffer) => {
                    resetIdleTimer();
                    size += c.length;
                    if (size > opts.maxBytes) { res.destroy(new Error(TOO_LARGE_ERROR_MSG)); return; }
                    chunks.push(c);
                });
                res.on('end', () => {
                    try {
                        done(undefined, decodeBody(Buffer.concat(chunks), res.headers['content-encoding'], opts.maxBytes));
                    } catch (e: any) {
                        done(e);
                    }
                });
                res.on('error', (e) => done(e));
            },
        );
        req.on('error', (e) => done(e));
    });
}

async function runPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
    let idx = 0;
    let failed = false;
    let firstError: unknown;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (!failed && idx < items.length) {
            const current = items[idx++];
            try {
                await worker(current);
            } catch (err) {
                if (!failed) {
                    failed = true;
                    firstError = err;
                }
                return;
            }
        }
    });
    await Promise.allSettled(workers);
    if (failed) throw firstError;
}

function isSafeRelFile(relFile: string): boolean {
    return !!relFile && !relFile.startsWith('/') && !relFile.includes('..') && !relFile.includes('\\');
}

function isPathInside(rootReal: string, targetReal: string): boolean {
    const prefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
    return targetReal === rootReal || targetReal.startsWith(prefix);
}

/** 不跟随符号链接地逐段校验并解析子目录真实路径，确保落在 baseDir 内部且沿途无符号链接 */
function resolveSafeRootDir(baseDir: string, ...segments: string[]): string | null {
    if (!fs.existsSync(baseDir)) return null;
    const baseReal = fs.realpathSync(baseDir);
    let cur = baseDir;
    for (const seg of segments) {
        cur = path.join(cur, seg);
        let stat: fs.Stats;
        try {
            stat = fs.lstatSync(cur);
        } catch {
            return null;
        }
        if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
    }
    const curReal = fs.realpathSync(cur);
    return isPathInside(baseReal, curReal) ? curReal : null;
}

/** 不跟随符号链接地逐段校验目标文件，确保为 rootReal 内的普通文件 */
function resolveSafeRegularFile(rootReal: string, relFile: string): string | null {
    if (!isSafeRelFile(relFile)) return null;
    const parts = relFile.split('/');
    let cur = rootReal;
    for (let i = 0; i < parts.length; i++) {
        cur = path.join(cur, parts[i]);
        let stat: fs.Stats;
        try {
            stat = fs.lstatSync(cur);
        } catch {
            return null;
        }
        if (stat.isSymbolicLink()) return null;
        if (i < parts.length - 1) {
            if (!stat.isDirectory()) return null;
        } else if (!stat.isFile()) {
            return null;
        }
    }
    const real = fs.realpathSync(cur);
    return isPathInside(rootReal, real) ? real : null;
}

/** 仅将 srcRootReal 内的普通文件暂存到 destDir，跳过所有符号链接与越界路径 */
function stageRegularFiles(srcRootReal: string, destDir: string, picked: string[]): string[] {
    fs.mkdirSync(destDir, { recursive: true });
    const staged: string[] = [];
    for (const relFile of picked) {
        const safeSrc = resolveSafeRegularFile(srcRootReal, relFile);
        if (!safeSrc) continue;
        const dst = path.join(destDir, ...relFile.split('/'));
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(safeSrc, dst);
        staged.push(relFile);
    }
    return staged;
}

/** 判断 ZIP 条目是否为 Unix 符号链接（versionMadeBy=UNIX 且 S_IFLNK=0120000） */
function isZipSymlink(entry: AdmZip.IZipEntry): boolean {
    const madeBy = entry.header.made >>> 8;
    const unixMode = (entry.header.attr >>> 16) & 0o170000;
    return madeBy === 3 && unixMode === 0o120000;
}

/** 下载 GitHub 仓库压缩包（tar.gz / zip，codeload 无 API 限流），按格式+repo@ref 去重进行中的请求 */
function downloadArchive(kind: 'tar.gz' | 'zip', source: GitHubSource, maxBytes: number): Promise<Buffer> {
    const key = `${kind}:${source.repo}@${source.ref}`;
    const inflight = inflightArchives.get(key);
    if (inflight) return inflight;

    const url = `https://codeload.github.com/${source.repo}/${kind}/${encodePathSegments(source.ref)}`;
    const task = withRetry(
        () => httpGetBuffer(url, { maxBytes, timeoutMs: TARBALL_TIMEOUT_MS, maxTotalMs: TARBALL_MAX_TOTAL_MS, acceptGzip: false }),
        TARBALL_RETRIES,
        1000,
    ).catch((e: any) => {
        if (e?.message === TIMEOUT_ERROR_MSG || e?.message === TOO_LARGE_ERROR_MSG) throw e;
        throw new Error(`Download failed (${source.repo}): ${e?.message || e}`);
    });
    inflightArchives.set(key, task);
    // 完成即移除（成功失败都清，失败后重试会重新下载）；两参 then 避免派生未处理的 rejection
    const clean = () => { inflightArchives.delete(key); };
    task.then(clean, clean);
    return task;
}

/** 从压缩包清单中定位包含目标路径的顶层目录（跳过 pax_global_header 等非目录头） */
function resolveArchiveTop(lines: string[], targetPath: string): string | null {
    const marker = `/${targetPath}/`;
    for (const line of lines) {
        const idx = line.indexOf(marker);
        if (idx <= 0) continue;
        const top = line.slice(0, idx);
        if (!top.includes('/') && top !== '.' && top !== '..') return top;
    }
    return null;
}

/** 进程内解压 codeload zip 包（不依赖系统 tar；跳过目录与符号链接条目，直接落盘普通文件） */
async function fetchViaZip(source: GitHubSource, destDir: string, opts: FetchGitHubDirOptions): Promise<string[]> {
    const maxTarballBytes = opts.maxTarballBytes ?? DEFAULT_TARBALL_MAX_BYTES;
    const zipBuf = await downloadArchive('zip', source, maxTarballBytes);
    const zip = new AdmZip(zipBuf);
    const entries = zip.getEntries();

    const top = resolveArchiveTop(entries.map(e => e.entryName), source.path);
    if (!top) {
        if (opts.selectFiles) opts.selectFiles([]);
        throw new Error(`Directory ${source.path} not found in package (${source.repo})`);
    }

    const dirPrefix = `${top}/${source.path}/`;
    const entryMap = new Map<string, AdmZip.IZipEntry>();
    const allRelFiles: string[] = [];
    for (const entry of entries) {
        if (entry.isDirectory || isZipSymlink(entry) || !entry.entryName.startsWith(dirPrefix)) continue;
        const relFile = entry.entryName.slice(dirPrefix.length);
        if (isSafeRelFile(relFile) && !entryMap.has(relFile)) {
            entryMap.set(relFile, entry);
            allRelFiles.push(relFile);
        }
    }

    const picked = (opts.selectFiles ? opts.selectFiles(allRelFiles) : allRelFiles).filter(isSafeRelFile);
    if (picked.length === 0) return [];

    fs.mkdirSync(destDir, { recursive: true });
    const staged: string[] = [];
    for (const relFile of picked) {
        const entry = entryMap.get(relFile);
        if (!entry) continue;
        const dst = path.join(destDir, ...relFile.split('/'));
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.writeFileSync(dst, entry.getData());
        staged.push(relFile);
    }
    return staged;
}

async function fetchViaTarball(source: GitHubSource, destDir: string, opts: FetchGitHubDirOptions): Promise<string[]> {
    if (!(await hasTar())) {
        return fetchViaZip(source, destDir, opts);
    }

    const maxTarballBytes = opts.maxTarballBytes ?? DEFAULT_TARBALL_MAX_BYTES;
    const tarball = await downloadArchive('tar.gz', source, maxTarballBytes);

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sema-gh-tar-'));
    let tarFailed = false;
    try {
        const tarFile = path.join(workDir, 'src.tar.gz');
        const extractDir = path.join(workDir, 'out');
        fs.writeFileSync(tarFile, tarball);
        fs.mkdirSync(extractDir);

        let listing = '';
        try {
            ({ stdout: listing } = await execFileP('tar', ['-tzf', 'src.tar.gz'], {
                cwd: workDir,
                maxBuffer: 64 * 1024 * 1024,
            }));
        } catch {
            tarFailed = true;
        }

        if (!tarFailed) {
            const lines = listing.split(/\r?\n/).filter(Boolean);
            const top = resolveArchiveTop(lines, source.path);
            if (!top) {
                if (opts.selectFiles) opts.selectFiles([]);
                throw new Error(`Directory ${source.path} not found in package (${source.repo})`);
            }

            // 只解压目标子路径，避免整包解压在 Windows 上碰到仓库其他位置的符号链接导致失败
            try {
                await execFileP('tar', ['-xzf', 'src.tar.gz', '-C', 'out', `${top}/${source.path}`], { cwd: workDir });
            } catch {
                tarFailed = true;
            }

            if (!tarFailed) {
                const extractedRoot = resolveSafeRootDir(extractDir, top, ...source.path.split('/'));
                if (!extractedRoot) {
                    if (opts.selectFiles) opts.selectFiles([]);
                    throw new Error(`Directory ${source.path} not found in package (${source.repo})`);
                }

                // 仅收集解压根目录内的真实普通文件（拒绝符号链接）
                const allRelFiles = walkRelFiles(extractedRoot);
                const picked = (opts.selectFiles ? opts.selectFiles(allRelFiles) : allRelFiles).filter(isSafeRelFile);
                if (picked.length === 0) return [];

                return stageRegularFiles(extractedRoot, destDir, picked);
            }
        }
    } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
    }

    return fetchViaZip(source, destDir, opts);
}

/** 递归收集目录下所有普通文件的相对路径（POSIX 分隔符），不跟随且跳过符号链接 */
function walkRelFiles(rootDir: string, prefix = ''): string[] {
    if (!fs.existsSync(rootDir)) return [];
    const out: string[] = [];
    for (const e of fs.readdirSync(rootDir, { withFileTypes: true })) {
        if (e.isSymbolicLink()) continue;
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        const full = path.join(rootDir, e.name);
        if (e.isDirectory()) out.push(...walkRelFiles(full, rel));
        else if (e.isFile() && isSafeRelFile(rel)) out.push(rel);
    }
    return out;
}

/**
 * 本机有 git (>= 2.22) 时走浅克隆 + blobless sparse-checkout：
 * GitHub 服务端仅将匹配 sparsePatterns 的文件打成一个压缩 packfile 流传回，大幅减少小文件 RTT。
 */
async function fetchViaGitSparse(source: GitHubSource, destDir: string, opts: FetchGitHubDirOptions): Promise<string[]> {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sema-gh-git-'));
    try {
        const git = (args: string[], timeout: number) =>
            execFileP('git', args, { cwd: workDir, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });

        await git(['init', '-q'], 10_000);
        await git(['remote', 'add', 'origin', `https://github.com/${source.repo}.git`], 10_000);
        await git(['config', 'core.sparseCheckout', 'true'], 10_000);

        const patterns = opts.sparsePatterns && opts.sparsePatterns.length > 0
            ? opts.sparsePatterns
            : [`/${source.path}/`];
        fs.mkdirSync(path.join(workDir, '.git', 'info'), { recursive: true });
        fs.writeFileSync(path.join(workDir, '.git', 'info', 'sparse-checkout'), `${patterns.join('\n')}\n`, 'utf8');

        await git(['fetch', '-q', '--depth=1', '--filter=blob:none', 'origin', source.ref], GIT_FETCH_TIMEOUT_MS);
        await git(['checkout', '-q', 'FETCH_HEAD'], GIT_CHECKOUT_TIMEOUT_MS);

        const srcRoot = resolveSafeRootDir(workDir, ...source.path.split('/'));
        const allRelFiles = srcRoot ? walkRelFiles(srcRoot) : [];
        const picked = (opts.selectFiles ? opts.selectFiles(allRelFiles) : allRelFiles).filter(isSafeRelFile);
        if (picked.length === 0 || !srcRoot) return [];

        return stageRegularFiles(srcRoot, destDir, picked);
    } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
    }
}

/** 按 repo@ref 去重并短时缓存 Trees API 响应，同仓库多包（如主包 + 依赖包）避免重复拉取 */
async function fetchRepoTree(source: GitHubSource, maxFileBytes: number): Promise<any | null> {
    const key = `${source.repo}@${source.ref}`;
    const cached = treeCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.data;

    const inflight = inflightTrees.get(key);
    if (inflight) return inflight;

    const treeUrl = `https://api.github.com/repos/${source.repo}/git/trees/${encodePathSegments(source.ref)}?recursive=1`;
    const task = (async () => {
        try {
            const buf = await withRetry(
                () => httpGetBuffer(treeUrl, { maxBytes: maxFileBytes, timeoutMs: REQUEST_TIMEOUT_MS }),
                TREE_API_RETRIES,
                600,
            );
            const data = JSON.parse(buf.toString('utf8'));
            if (data && Array.isArray(data.tree) && !data.truncated) {
                if (treeCache.size >= TREE_CACHE_MAX_ENTRIES) {
                    const oldest = treeCache.keys().next().value;
                    if (oldest) treeCache.delete(oldest);
                }
                treeCache.set(key, { data, expiresAt: Date.now() + TREE_CACHE_TTL_MS });
            }
            return data;
        } catch (err) {
            if (err instanceof HttpStatusError && (err.statusCode === 403 || err.statusCode === 429)) {
                return null;
            }
            throw err;
        }
    })();

    inflightTrees.set(key, task);
    const clean = () => { inflightTrees.delete(key); };
    task.then(clean, clean);
    return task;
}

async function downloadRawFiles(
    source: GitHubSource,
    picked: string[],
    destDir: string,
    maxFileBytes: number,
    concurrency: number,
): Promise<void> {
    const rawBase = `https://raw.githubusercontent.com/${source.repo}/${encodePathSegments(source.ref)}/${encodePathSegments(source.path)}`;
    fs.mkdirSync(destDir, { recursive: true });
    await runPool(picked, concurrency, async (relFile) => {
        const url = `${rawBase}/${encodePathSegments(relFile)}`;
        const content = await withRetry(
            () => httpGetBuffer(url, { maxBytes: maxFileBytes, timeoutMs: REQUEST_TIMEOUT_MS }),
            RAW_FILE_RETRIES,
            500,
        );
        const outFile = path.join(destDir, ...relFile.split('/'));
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, content);
    });
}

async function fetchViaTreeFirst(source: GitHubSource, destDir: string, opts: FetchGitHubDirOptions): Promise<string[]> {
    // 本机有 git 时优先走 blobless sparse-checkout（一次 packfile 压缩流，无 API 限流、无数百次 HTTP RTT）
    if (opts.preferGit !== false && await hasGit()) {
        try {
            return await fetchViaGitSparse(source, destDir, opts);
        } catch {
            // git 拉取失败（版本/代理/网络等）无缝回退 Trees API + raw
        }
    }

    const maxFileBytes = opts.maxFileBytes ?? DEFAULT_FILE_MAX_BYTES;
    const concurrency = opts.concurrency ?? DEFAULT_CONCURRENCY;
    const treeData = await fetchRepoTree(source, maxFileBytes);

    // 403/429 限流或大仓库 tree 截断时自动回退 codeload tarball
    if (!treeData || !Array.isArray(treeData.tree) || treeData.truncated) {
        return fetchViaTarball(source, destDir, opts);
    }

    const dirPrefix = `${source.path}/`;
    const allRelFiles: string[] = [];
    for (const node of treeData.tree) {
        if (node?.type !== 'blob' || typeof node.path !== 'string' || !node.path.startsWith(dirPrefix)) continue;
        const relFile = node.path.slice(dirPrefix.length);
        if (isSafeRelFile(relFile)) allRelFiles.push(relFile);
    }

    const picked = (opts.selectFiles ? opts.selectFiles(allRelFiles) : allRelFiles).filter(isSafeRelFile);
    if (picked.length === 0) return [];

    await downloadRawFiles(source, picked, destDir, maxFileBytes, concurrency);
    return picked;
}

/** 将 GitHub 仓库中 source.path 下的目标文件拉取到 destDir，返回已落盘的相对文件路径列表 */
export function fetchGitHubDir(source: GitHubSource, destDir: string, opts: FetchGitHubDirOptions): Promise<string[]> {
    return opts.strategy === 'tree-first'
        ? fetchViaTreeFirst(source, destDir, opts)
        : fetchViaTarball(source, destDir, opts);
}
