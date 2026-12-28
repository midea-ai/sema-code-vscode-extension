/**
 * External configuration importer for Claude Code / Codex / Cursor.
 * Pure orchestration depending only on `ImportFs` and `ImportCore`.
 */
import { HOOK_EVENTS } from '../hooks/types.js';
import type { CliMcpServerConfig, CliMcpTransport } from '../mcp/types.js';
import { parseToml } from './toml.js';
import type {
  CategoryPreview,
  ImportCategory,
  ImportCore,
  ImportFs,
  ImportItem,
  ImportPreview,
  ImportResult,
  ImportRoots,
  ImportScope,
  ImportSource,
  SourceStatus,
} from './types.js';
import { IMPORT_CATEGORIES, IMPORT_SOURCES } from './types.js';

const SUPPORTED_HOOK_EVENTS = new Set<string>(HOOK_EVENTS);

function joinPath(sep: string, ...parts: string[]): string {
  const cleaned = parts.filter(Boolean);
  let out = cleaned[0].replace(/[\\/]+$/, '');
  for (const p of cleaned.slice(1)) {
    out += sep + p.replace(/^[\\/]+/, '').replace(/[\\/]+$/, '');
  }
  return out;
}

type Join = (...parts: string[]) => string;
const joiner =
  (roots: ImportRoots): Join =>
  (...p) =>
    joinPath(roots.sep, ...p);

function displayPath(roots: ImportRoots, p: string): string {
  if (roots.project && p.startsWith(roots.project)) {
    return p.slice(roots.project.length).replace(/^[\\/]+/, '') || '.';
  }
  if (roots.home && p.startsWith(roots.home)) {
    return '~' + p.slice(roots.home.length);
  }
  return p;
}

function findClaudeProject(
  projects: unknown,
  roots: ImportRoots,
): Record<string, unknown> | undefined {
  if (!projects || typeof projects !== 'object' || !roots.project) {
    return undefined;
  }
  const map = projects as Record<string, Record<string, unknown>>;
  if (map[roots.project] !== undefined) return map[roots.project];
  if (roots.sep !== '\\') return undefined;
  const norm = (p: string) =>
    p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  const want = norm(roots.project);
  const key = Object.keys(map).find((k) => norm(k) === want);
  return key === undefined ? undefined : map[key];
}

function semaRootForScope(roots: ImportRoots, scope: ImportScope): string {
  if (scope === 'user') return roots.semaRoot;
  return joinPath(roots.sep, roots.project!, '.sema');
}

function sourceRoots(source: ImportSource, roots: ImportRoots): string[] {
  const j = joiner(roots);
  const P = roots.project;
  switch (source) {
    case 'claude':
      return [
        j(roots.home, '.claude'),
        j(roots.home, '.claude.json'),
        ...(P ? [j(P, '.claude'), j(P, '.mcp.json'), j(P, 'CLAUDE.md')] : []),
      ];
    case 'codex':
      return [
        j(roots.home, '.codex'),
        ...(P ? [j(P, '.codex'), j(P, '.agents')] : []),
      ];
    case 'cursor':
      return [j(roots.home, '.cursor'), ...(P ? [j(P, '.cursor')] : [])];
  }
}

async function exists(fs: ImportFs, p: string): Promise<boolean> {
  try {
    return await fs.exists(p);
  } catch {
    return false;
  }
}

async function readText(fs: ImportFs, p: string): Promise<string | undefined> {
  try {
    return await fs.readFile(p);
  } catch {
    return undefined;
  }
}

async function readJson(
  fs: ImportFs,
  p: string,
): Promise<Record<string, unknown> | undefined> {
  const text = await readText(fs, p);
  if (text === undefined) return undefined;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

async function listMd(
  fs: ImportFs,
  j: Join,
  dir: string,
  recursive: boolean,
  prefix: string[] = [],
): Promise<{ file: string; rel: string[] }[]> {
  const entries = (await fs.readDir(dir)).filter((e) => !e.name.startsWith('.'));
  const nested = await Promise.all(
    entries.map(async (e) => {
      const full = j(dir, e.name);
      if (e.isDir) {
        return recursive ? listMd(fs, j, full, true, [...prefix, e.name]) : [];
      }
      return /\.md$/i.test(e.name)
        ? [{ file: full, rel: [...prefix, e.name] }]
        : [];
    }),
  );
  return nested.flat();
}

interface Ctx {
  fs: ImportFs;
  roots: ImportRoots;
  j: Join;
  cats: Record<ImportCategory, CategoryPreview>;
}

function copyItem(
  category: ImportCategory,
  scope: ImportScope,
  name: string,
  src: string,
  dst: string,
  dir: boolean,
): ImportItem {
  return {
    id: `${category}:${scope}:${name}`,
    category,
    scope,
    name,
    sourcePath: src,
    exists: false,
    payload: { kind: 'copy', src, dst, dir },
  };
}

async function scanSkills(ctx: Ctx, dir: string, scope: ImportScope) {
  const { fs, roots, j } = ctx;
  const dirs = (await fs.readDir(dir)).filter(
    (e) => e.isDir && !e.name.startsWith('.'),
  );
  const flags = await Promise.all(
    dirs.map((e) => exists(fs, j(dir, e.name, 'SKILL.md'))),
  );
  const skills = dirs.filter((_, i) => flags[i]);
  if (skills.length === 0) return;
  ctx.cats.skill.sourcePaths.push({ path: dir, scope });
  for (const e of skills) {
    ctx.cats.skill.items.push(
      copyItem(
        'skill',
        scope,
        e.name,
        j(dir, e.name),
        j(semaRootForScope(roots, scope), 'skills', e.name),
        true,
      ),
    );
  }
}

async function scanMd(
  ctx: Ctx,
  category: 'agent' | 'command',
  dir: string,
  scope: ImportScope,
) {
  const { fs, roots, j } = ctx;
  const files = await listMd(fs, j, dir, category === 'command');
  if (files.length === 0) return;
  ctx.cats[category].sourcePaths.push({ path: dir, scope });
  const dstDir = j(
    semaRootForScope(roots, scope),
    category === 'agent' ? 'agents' : 'commands',
  );
  for (const { file, rel } of files) {
    const name = rel.join(':').replace(/\.md$/i, '');
    ctx.cats[category].items.push(
      copyItem(category, scope, name, file, j(dstDir, ...rel), false),
    );
  }
}

function scanRule(ctx: Ctx, src: string, scope: ImportScope) {
  const { roots, j } = ctx;
  const dst =
    scope === 'user'
      ? j(semaRootForScope(roots, 'user'), 'AGENTS.md')
      : j(roots.project!, 'AGENTS.md');
  ctx.cats.rule.items.push(copyItem('rule', scope, 'AGENTS.md', src, dst, false));
  ctx.cats.rule.sourcePaths.push({ path: src, scope });
}

function claudeProjectSlugs(project: string): string[] {
  const base = project.replace(/[\\/]+$/, '');
  return [
    ...new Set([
      base.replace(/[^a-zA-Z0-9]/g, '-'),
      base.replace(/[\\/]/g, '-'),
    ]),
  ];
}

async function scanMemory(ctx: Ctx) {
  const { fs, roots, j } = ctx;
  if (!roots.project) return;
  for (const slug of claudeProjectSlugs(roots.project)) {
    const src = j(roots.home, '.claude', 'projects', slug, 'memory');
    if ((await fs.readDir(src)).length === 0) continue;
    ctx.cats.memory.items.push(
      copyItem(
        'memory',
        'project',
        'Memory',
        src,
        j(semaRootForScope(roots, 'project'), 'memory'),
        true,
      ),
    );
    ctx.cats.memory.sourcePaths.push({ path: src, scope: 'project' });
    return;
  }
}

function scanMcpServers(
  ctx: Ctx,
  servers: unknown,
  scope: ImportScope,
  file: string,
) {
  if (!servers || typeof servers !== 'object') return;
  let found = false;
  for (const [name, rawVal] of Object.entries(
    servers as Record<string, unknown>,
  )) {
    if (!rawVal || typeof rawVal !== 'object' || !name.trim()) continue;
    const raw = rawVal as Record<string, unknown>;
    const type = String(raw.type ?? '').toLowerCase();
    const transport: CliMcpTransport =
      type === 'sse'
        ? 'sse'
        : type === 'http' || (!raw.command && raw.url)
          ? 'http'
          : 'stdio';
    const config: Record<string, unknown> = {
      name: name.trim(),
      transport,
      env: raw.env,
    };
    if (transport === 'stdio') {
      config.command = raw.command;
      config.args = raw.args;
    } else {
      config.url = raw.url;
      config.headers = raw.headers;
    }
    if (raw.enabled === false || raw.disabled === true) {
      config.enabled = false;
    }
    for (const [k, v] of Object.entries(config)) {
      if (v === undefined) delete config[k];
    }
    const typedConfig = config as unknown as Omit<CliMcpServerConfig, 'scope'>;
    const detail =
      transport === 'stdio'
        ? [typedConfig.command, ...(typedConfig.args ?? [])]
            .filter(Boolean)
            .join(' ')
        : (typedConfig.url ?? '');
    found = true;
    ctx.cats.mcp.items.push({
      id: `mcp:${scope}:${typedConfig.name}`,
      category: 'mcp',
      scope,
      name: typedConfig.name,
      detail,
      sourcePath: file,
      exists: false,
      payload: { kind: 'mcp', config: typedConfig },
    });
  }
  if (found) ctx.cats.mcp.sourcePaths.push({ path: file, scope });
}

async function scanMcpJson(ctx: Ctx, file: string, scope: ImportScope) {
  scanMcpServers(ctx, (await readJson(ctx.fs, file))?.mcpServers, scope, file);
}

async function scanMcpToml(ctx: Ctx, file: string, scope: ImportScope) {
  const text = await readText(ctx.fs, file);
  if (text === undefined) return;
  let parsed: Record<string, unknown>;
  try {
    parsed = parseToml(text);
  } catch {
    return;
  }
  const mcpServers = parsed?.mcp_servers;
  if (!mcpServers || typeof mcpServers !== 'object') return;
  const servers: Record<string, unknown> = {};
  for (const [name, rawVal] of Object.entries(
    mcpServers as Record<string, unknown>,
  )) {
    if (!rawVal || typeof rawVal !== 'object') continue;
    const raw = rawVal as Record<string, unknown>;
    const headers: Record<string, string> = {
      ...((raw.http_headers as Record<string, string> | undefined) ?? {}),
    };
    if (
      typeof raw.bearer_token_env_var === 'string' &&
      raw.bearer_token_env_var
    ) {
      headers.Authorization = `Bearer \${${raw.bearer_token_env_var}}`;
    }
    servers[name] = {
      command: raw.command,
      args: raw.args,
      env: raw.env,
      url: raw.url,
      headers: Object.keys(headers).length ? headers : undefined,
      enabled: raw.enabled,
    };
  }
  scanMcpServers(ctx, servers, scope, file);
}

async function scanHooks(ctx: Ctx, file: string, scope: ImportScope) {
  const data = await readJson(ctx.fs, file);
  const hooks = data?.hooks;
  if (!hooks || typeof hooks !== 'object') return;
  const dstFile = ctx.j(semaRootForScope(ctx.roots, scope), 'hooks', 'hooks.json');
  let found = false;
  for (const [event, groups] of Object.entries(
    hooks as Record<string, unknown>,
  )) {
    if (!SUPPORTED_HOOK_EVENTS.has(event) || !Array.isArray(groups)) continue;
    for (const g of groups) {
      const matcher =
        typeof g?.matcher === 'string' && g.matcher.trim()
          ? g.matcher.trim()
          : undefined;
      for (const cmd of Array.isArray(g?.hooks) ? g.hooks : []) {
        if (
          (cmd?.type !== undefined && cmd.type !== 'command') ||
          typeof cmd?.command !== 'string' ||
          !cmd.command.trim()
        ) {
          continue;
        }
        const command = cmd.command.trim();
        const id = `hook:${scope}:${event}:${command}`;
        if (ctx.cats.hook.items.some((i) => i.id === id)) continue;
        found = true;
        ctx.cats.hook.items.push({
          id,
          category: 'hook',
          scope,
          name: event,
          detail: matcher ? `${matcher} · ${command}` : command,
          sourcePath: file,
          exists: false,
          payload: {
            kind: 'hook',
            event,
            matcher,
            command,
            timeout: typeof cmd.timeout === 'number' ? cmd.timeout : undefined,
            dstFile,
          },
        });
      }
    }
  }
  if (found) ctx.cats.hook.sourcePaths.push({ path: file, scope });
}

async function scanSource(
  fs: ImportFs,
  roots: ImportRoots,
  source: ImportSource,
): Promise<CategoryPreview[]> {
  const cats = {} as Record<ImportCategory, CategoryPreview>;
  for (const c of IMPORT_CATEGORIES) {
    cats[c] = { category: c, sourcePaths: [], items: [] };
  }
  const j = joiner(roots);
  const ctx: Ctx = { fs, roots, j, cats };
  const H = roots.home;
  const P = roots.project;

  if (source === 'claude') {
    const claudeJsonFile = j(H, '.claude.json');
    const claudeJson = await readJson(fs, claudeJsonFile);
    scanMcpServers(ctx, claudeJson?.mcpServers, 'user', claudeJsonFile);
    await scanSkills(ctx, j(H, '.claude', 'skills'), 'user');
    await scanMd(ctx, 'agent', j(H, '.claude', 'agents'), 'user');
    await scanMd(ctx, 'command', j(H, '.claude', 'commands'), 'user');
    await scanHooks(ctx, j(H, '.claude', 'settings.json'), 'user');
    if (await exists(fs, j(H, '.claude', 'CLAUDE.md'))) {
      scanRule(ctx, j(H, '.claude', 'CLAUDE.md'), 'user');
    }
    if (P) {
      await scanMcpJson(ctx, j(P, '.mcp.json'), 'project');
      scanMcpServers(
        ctx,
        findClaudeProject(claudeJson?.projects, roots)?.mcpServers,
        'project',
        claudeJsonFile,
      );
      await scanSkills(ctx, j(P, '.claude', 'skills'), 'project');
      await scanMd(ctx, 'agent', j(P, '.claude', 'agents'), 'project');
      await scanMd(ctx, 'command', j(P, '.claude', 'commands'), 'project');
      await scanHooks(ctx, j(P, '.claude', 'settings.json'), 'project');
      await scanHooks(ctx, j(P, '.claude', 'settings.local.json'), 'project');
      for (const f of [j(P, 'CLAUDE.md'), j(P, '.claude', 'CLAUDE.md')]) {
        if (await exists(fs, f)) {
          scanRule(ctx, f, 'project');
          break;
        }
      }
      await scanMemory(ctx);
    }
  } else if (source === 'codex') {
    await scanMcpToml(ctx, j(H, '.codex', 'config.toml'), 'user');
    await scanSkills(ctx, j(H, '.codex', 'skills'), 'user');
    await scanSkills(ctx, j(H, '.agents', 'skills'), 'user');
    if (await exists(fs, j(H, '.codex', 'AGENTS.md'))) {
      scanRule(ctx, j(H, '.codex', 'AGENTS.md'), 'user');
    }
    if (P) {
      await scanMcpToml(ctx, j(P, '.codex', 'config.toml'), 'project');
      await scanSkills(ctx, j(P, '.agents', 'skills'), 'project');
    }
  } else {
    await scanMcpJson(ctx, j(H, '.cursor', 'mcp.json'), 'user');
    await scanSkills(ctx, j(H, '.cursor', 'skills'), 'user');
    await scanMd(ctx, 'agent', j(H, '.cursor', 'agents'), 'user');
    await scanMd(ctx, 'command', j(H, '.cursor', 'commands'), 'user');
    if (P) {
      await scanMcpJson(ctx, j(P, '.cursor', 'mcp.json'), 'project');
      await scanSkills(ctx, j(P, '.cursor', 'skills'), 'project');
      await scanMd(ctx, 'agent', j(P, '.cursor', 'agents'), 'project');
      await scanMd(ctx, 'command', j(P, '.cursor', 'commands'), 'project');
    }
  }

  for (const cat of Object.values(cats)) {
    const seen = new Set<string>();
    cat.items = cat.items.filter((i) =>
      seen.has(i.id) ? false : (seen.add(i.id), true),
    );
  }
  return IMPORT_CATEGORIES.map((c) => cats[c]);
}

function hookKey(event: string, command: string): string {
  return `${event}\n${command.trim()}`;
}

async function readTargetHooks(
  fs: ImportFs,
  file: string,
): Promise<{ ok: boolean; data: { hooks: Record<string, unknown[]> }; keys: Set<string> }> {
  const keys = new Set<string>();
  const text = await readText(fs, file);
  let data: Record<string, unknown> = { hooks: {} };
  if (text?.trim()) {
    try {
      const parsed = JSON.parse(text);
      data = parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return { ok: false, data: { hooks: {} }, keys };
    }
    if (!data.hooks || typeof data.hooks !== 'object') {
      data.hooks = {};
    }
  }
  const hooksObj = data.hooks as Record<string, unknown[]>;
  for (const [event, groups] of Object.entries(hooksObj)) {
    for (const g of Array.isArray(groups) ? groups : []) {
      const grp = g as { hooks?: { command?: unknown }[] };
      for (const cmd of Array.isArray(grp?.hooks) ? grp.hooks : []) {
        if (typeof cmd?.command === 'string') {
          keys.add(hookKey(event, cmd.command));
        }
      }
    }
  }
  return { ok: true, data: data as { hooks: Record<string, unknown[]> }, keys };
}

export async function detectSources(
  fs: ImportFs,
  roots: ImportRoots,
): Promise<SourceStatus[]> {
  return Promise.all(
    IMPORT_SOURCES.map(async (source) => {
      const flags = await Promise.all(
        sourceRoots(source, roots).map((p) => exists(fs, p)),
      );
      return { source, detected: flags.some(Boolean) };
    }),
  );
}

async function mcpNames(core: ImportCore): Promise<Set<string>> {
  const names = new Set<string>();
  try {
    for (const s of (await core.getMCPServerInfo()) ?? []) {
      const n = s?.config?.name ?? s?.name;
      if (typeof n === 'string') names.add(n);
    }
  } catch {
    // Ignore if core MCP manager is unavailable
  }
  return names;
}

export async function previewImport(
  fs: ImportFs,
  roots: ImportRoots,
  core: ImportCore,
  source: ImportSource,
): Promise<ImportPreview> {
  const categories = await scanSource(fs, roots, source);
  const items = categories.flatMap((c) => c.items);
  const names = items.some((i) => i.payload.kind === 'mcp')
    ? await mcpNames(core)
    : new Set<string>();
  const hookFiles = [
    ...new Set(
      items.flatMap((i) =>
        i.payload.kind === 'hook' ? [i.payload.dstFile] : [],
      ),
    ),
  ];
  const hookKeys = new Map(
    await Promise.all(
      hookFiles.map(async (f) => [f, (await readTargetHooks(fs, f)).keys] as const),
    ),
  );
  await Promise.all(
    items.map(async (item) => {
      const p = item.payload;
      if (p.kind === 'mcp') {
        item.exists = names.has(item.name);
      } else if (p.kind === 'copy') {
        item.exists = await exists(fs, p.dst);
      } else {
        item.exists = hookKeys.get(p.dstFile)!.has(hookKey(p.event, p.command));
      }
      item.sourcePath = displayPath(roots, item.sourcePath);
    }),
  );
  for (const cat of categories) {
    cat.sourcePaths = cat.sourcePaths.map((s) => ({
      ...s,
      path: displayPath(roots, s.path),
    }));
  }
  return { source, hasProject: Boolean(roots.project), categories };
}

export async function executeImport(
  fs: ImportFs,
  _roots: ImportRoots,
  core: ImportCore,
  items: readonly ImportItem[],
): Promise<ImportResult> {
  const result: ImportResult = { imported: 0, skipped: 0, failed: 0 };
  const touched = new Set<ImportCategory>();
  const names = items.some((i) => i.payload.kind === 'mcp')
    ? await mcpNames(core)
    : new Set<string>();
  const hooksByFile = new Map<string, ImportItem[]>();

  for (const item of items) {
    const p = item.payload;
    if (p.kind === 'hook') {
      const list = hooksByFile.get(p.dstFile) ?? [];
      list.push(item);
      hooksByFile.set(p.dstFile, list);
      continue;
    }
    try {
      if (p.kind === 'mcp') {
        if (names.has(item.name)) {
          result.skipped += 1;
          continue;
        }
        await core.addMCPServer({ ...p.config, scope: item.scope });
        names.add(item.name);
      } else {
        if (await exists(fs, p.dst)) {
          result.skipped += 1;
          continue;
        }
        if (p.dir) {
          await fs.copyDir(p.src, p.dst);
        } else {
          await fs.writeFile(p.dst, await fs.readFile(p.src));
        }
      }
      result.imported += 1;
      touched.add(item.category);
    } catch {
      result.failed += 1;
    }
  }

  for (const [file, list] of hooksByFile) {
    const target = await readTargetHooks(fs, file);
    if (!target.ok) {
      result.failed += list.length;
      continue;
    }
    let added = 0;
    for (const item of list) {
      const p = item.payload as Extract<ImportItem['payload'], { kind: 'hook' }>;
      const key = hookKey(p.event, p.command);
      if (target.keys.has(key)) {
        result.skipped += 1;
        continue;
      }
      const groups = Array.isArray(target.data.hooks[p.event])
        ? target.data.hooks[p.event]
        : (target.data.hooks[p.event] = []);
      let group = groups.find(
        (g) =>
          g &&
          typeof g === 'object' &&
          Array.isArray((g as { hooks?: unknown[] }).hooks) &&
          ((g as { matcher?: string }).matcher ?? undefined) === p.matcher,
      ) as { matcher?: string; hooks: Record<string, unknown>[] } | undefined;
      if (!group) {
        group = p.matcher ? { matcher: p.matcher, hooks: [] } : { hooks: [] };
        groups.push(group);
      }
      group.hooks.push(
        p.timeout !== undefined
          ? { type: 'command', command: p.command, timeout: p.timeout }
          : { type: 'command', command: p.command },
      );
      target.keys.add(key);
      added += 1;
    }
    if (added === 0) continue;
    try {
      await fs.writeFile(file, JSON.stringify(target.data, null, 2) + '\n');
      result.imported += added;
      touched.add('hook');
    } catch {
      result.failed += added;
    }
  }

  const refresh: Partial<Record<ImportCategory, () => Promise<unknown>>> = {
    skill: () => core.getSkillsInfo(true),
    agent: () => core.getAgentsInfo(true),
    command: () => core.getCommandsInfo(true),
    hook: () => core.getHooksInfo(true),
    rule: () => core.getRuleInfo(true),
    memory: () => core.getMemoryInfo(true),
  };
  await Promise.allSettled([...touched].map((c) => refresh[c]?.()));
  return result;
}
