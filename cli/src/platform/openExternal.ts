import { spawn, type SpawnOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export interface OpenExternalCommand {
  readonly command: string;
  readonly args: readonly string[];
}

export interface OpenExternalResult {
  readonly ok: boolean;
  readonly target: string;
  readonly command?: string;
  readonly error?: string;
}

export type OpenExternalSpawn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => Promise<{ readonly ok: boolean; readonly error?: string }>;

export function isUrlTarget(target: string): boolean {
  return /^(?:https?|file):\/\//i.test(target.trim());
}

/**
 * Resolves the platform-specific command to open a local file or URL
 * with the OS default handler (macOS `open`, Linux `xdg-open`, Windows `cmd /c start`).
 */
export function buildOpenExternalCommand(
  target: string,
  platform: NodeJS.Platform = process.platform,
): OpenExternalCommand {
  if (platform === 'darwin') {
    return { command: 'open', args: [target] };
  }
  if (platform === 'win32') {
    return { command: 'cmd', args: ['/c', 'start', '', target] };
  }
  return { command: 'xdg-open', args: [target] };
}

function defaultSpawn(
  command: string,
  args: readonly string[],
  options: SpawnOptions,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  return new Promise((resolvePromise) => {
    try {
      const child = spawn(command, [...args], {
        ...options,
        detached: true,
        stdio: 'ignore',
      });
      let settled = false;
      child.once('error', (err) => {
        if (settled) return;
        settled = true;
        resolvePromise({ ok: false, error: err.message });
      });
      child.once('spawn', () => {
        if (settled) return;
        settled = true;
        child.unref();
        resolvePromise({ ok: true });
      });
    } catch (err) {
      resolvePromise({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

export interface OpenExternalOptions {
  readonly platform?: NodeJS.Platform;
  readonly workingDir?: string;
  readonly checkExists?: boolean;
  readonly spawnImpl?: OpenExternalSpawn;
}

/**
 * Opens a local file (e.g. generated PNG) or URL using the OS default app.
 */
export async function openExternal(
  rawTarget: string,
  options: OpenExternalOptions = {},
): Promise<OpenExternalResult> {
  const trimmed = rawTarget.trim();
  if (!trimmed) {
    return { ok: false, target: '', error: 'Empty target path' };
  }

  const isUrl = isUrlTarget(trimmed);
  const resolvedTarget = isUrl
    ? trimmed
    : options.workingDir
      ? resolve(options.workingDir, trimmed)
      : resolve(trimmed);

  const shouldCheckExists = options.checkExists ?? !isUrl;
  if (shouldCheckExists && !existsSync(resolvedTarget)) {
    return {
      ok: false,
      target: resolvedTarget,
      error: `File not found: ${resolvedTarget}`,
    };
  }

  const { command, args } = buildOpenExternalCommand(
    resolvedTarget,
    options.platform ?? process.platform,
  );
  const spawnFn = options.spawnImpl ?? defaultSpawn;
  const res = await spawnFn(command, args, {
    windowsHide: true,
  });

  if (!res.ok) {
    return {
      ok: false,
      target: resolvedTarget,
      command,
      error: res.error ?? `Failed to launch ${command}`,
    };
  }

  return {
    ok: true,
    target: resolvedTarget,
    command,
  };
}
