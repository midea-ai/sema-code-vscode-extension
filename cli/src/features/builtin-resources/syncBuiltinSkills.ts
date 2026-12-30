import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCliConfig, saveCliConfig } from '../../config/cliConfig.js';

export interface BuiltinSkillCard {
  readonly name?: string;
  readonly description?: string;
  readonly category?: string;
  readonly order?: number;
  readonly defaultInstall?: boolean;
}

export interface BuiltinSkillDescriptor {
  readonly id: string;
  readonly dir: string;
  readonly card: BuiltinSkillCard;
}

export interface SyncBuiltinSkillsOptions {
  readonly semaRootDir: string;
  readonly pkgVersion: string;
  readonly resourcesDir?: string;
}

export interface SyncBuiltinSkillsResult {
  readonly installed: readonly string[];
  readonly skippedExisting: readonly string[];
  readonly skippedHandled: readonly string[];
  readonly versionRecorded: boolean;
}

function readJsonFile<T>(filePath: string): T | null {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

/**
 * Resolves the bundled `cli/resources` directory relative to the npm package root.
 * Works both from bundled `dist/main.js` and unbundled `src/...` during tests.
 */
export function resolveBuiltinResourcesDir(
  fromUrl: string = import.meta.url,
): string | null {
  let cursor = dirname(fileURLToPath(fromUrl));
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(cursor, 'resources');
    const pkgPath = join(cursor, 'package.json');
    if (existsSync(join(candidate, 'skills')) && existsSync(pkgPath)) {
      const pkg = readJsonFile<{ name?: string }>(pkgPath);
      if (pkg?.name === 'sema-code') {
        return candidate;
      }
    }
    const parent = resolve(cursor, '..');
    if (parent === cursor) break;
    cursor = parent;
  }
  return null;
}

/**
 * Scans local skill directories under `<resourcesDir>/skills/<id>/` that contain `SKILL.md`.
 */
export function scanBuiltinDefaultSkills(
  resourcesDir: string,
): BuiltinSkillDescriptor[] {
  const skillsRoot = join(resourcesDir, 'skills');
  if (!existsSync(skillsRoot)) return [];

  const results: BuiltinSkillDescriptor[] = [];
  for (const entry of readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(skillsRoot, entry.name);
    if (!existsSync(join(dir, 'SKILL.md'))) continue;
    const card = readJsonFile<BuiltinSkillCard>(join(dir, 'card.json')) ?? {};
    if (!card.defaultInstall) continue;
    results.push({ id: entry.name, dir, card });
  }

  return results.sort(
    (a, b) =>
      (a.card.order ?? Number.POSITIVE_INFINITY) -
        (b.card.order ?? Number.POSITIVE_INFINITY) || a.id.localeCompare(b.id),
  );
}

/**
 * Synchronizes bundled default-install skills into `<semaRootDir>/skills/`.
 *
 * Safety & non-destructive guarantees:
 * - Only installs skills not yet recorded in `handledDefaultSkills` AND not already present in `~/.sema/skills/<id>`.
 * - If a skill directory already exists (e.g. customized by user or installed via VSCode plugin), it is NEVER overwritten,
 *   and its id is recorded as handled.
 * - If a skill id was previously handled and later uninstalled by the user, it is NOT reinstalled.
 * - Records `builtinResourcesVersion` in `~/.sema/cli/config.json` once sync succeeds.
 */
export function syncBuiltinSkills(
  options: SyncBuiltinSkillsOptions,
): SyncBuiltinSkillsResult {
  const resourcesDir = options.resourcesDir ?? resolveBuiltinResourcesDir();
  if (!resourcesDir || !existsSync(resourcesDir)) {
    return {
      installed: [],
      skippedExisting: [],
      skippedHandled: [],
      versionRecorded: false,
    };
  }

  const config = loadCliConfig(options.semaRootDir);
  const handledSet = new Set(config.handledDefaultSkills);
  const defaultSkills = scanBuiltinDefaultSkills(resourcesDir);

  if (
    config.builtinResourcesVersion === options.pkgVersion &&
    defaultSkills.every((s) => handledSet.has(s.id))
  ) {
    return {
      installed: [],
      skippedExisting: [],
      skippedHandled: defaultSkills.map((s) => s.id),
      versionRecorded: false,
    };
  }

  const userSkillsDir = join(options.semaRootDir, 'skills');
  const installed: string[] = [];
  const skippedExisting: string[] = [];
  const skippedHandled: string[] = [];
  const newlyHandled: string[] = [];
  let hadFailure = false;

  for (const skill of defaultSkills) {
    if (handledSet.has(skill.id)) {
      skippedHandled.push(skill.id);
      continue;
    }

    const destDir = join(userSkillsDir, skill.id);
    if (existsSync(destDir)) {
      // Respect existing user-modified or plugin-installed skill; do not overwrite.
      skippedExisting.push(skill.id);
      newlyHandled.push(skill.id);
      continue;
    }

    try {
      mkdirSync(userSkillsDir, { recursive: true });
      cpSync(skill.dir, destDir, { recursive: true });
      installed.push(skill.id);
      newlyHandled.push(skill.id);
    } catch {
      hadFailure = true;
    }
  }

  const nextHandled = [...new Set([...config.handledDefaultSkills, ...newlyHandled])];
  const shouldRecordVersion = !hadFailure;

  if (
    newlyHandled.length > 0 ||
    (shouldRecordVersion && config.builtinResourcesVersion !== options.pkgVersion)
  ) {
    saveCliConfig(options.semaRootDir, {
      handledDefaultSkills: nextHandled,
      ...(shouldRecordVersion
        ? { builtinResourcesVersion: options.pkgVersion }
        : {}),
    });
  }

  return {
    installed,
    skippedExisting,
    skippedHandled,
    versionRecorded: shouldRecordVersion,
  };
}
