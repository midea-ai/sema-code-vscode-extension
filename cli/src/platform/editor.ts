import { spawnSync } from 'node:child_process';

export interface EditorCommandSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly display: string;
}

export interface OpenEditorOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly onBeforeOpen?: () => void;
  readonly onAfterClose?: () => void;
}

export interface OpenEditorResult {
  readonly ok: boolean;
  readonly editor: string;
  readonly status?: number | null;
  readonly error?: string;
}

function splitCommandLine(raw: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

export function resolveEditorCommand(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): EditorCommandSpec {
  const configured = (env.VISUAL || env.EDITOR || '').trim();
  if (configured) {
    const parts = splitCommandLine(configured);
    if (parts.length > 0) {
      return {
        command: parts[0]!,
        args: parts.slice(1),
        display: configured,
      };
    }
  }
  if (platform === 'win32') {
    return { command: 'notepad', args: [], display: 'notepad' };
  }
  return { command: 'vi', args: [], display: 'vi' };
}

export function openFileInEditor(
  filePath: string,
  options: OpenEditorOptions = {},
): OpenEditorResult {
  const spec = resolveEditorCommand(options.env, options.platform);
  const stdin = process.stdin;
  const hadRawMode = Boolean(
    stdin.isTTY && typeof stdin.setRawMode === 'function' && stdin.isRaw,
  );

  try {
    if (hadRawMode) {
      stdin.setRawMode(false);
    }
    stdin.pause();
    options.onBeforeOpen?.();

    const result = spawnSync(spec.command, [...spec.args, filePath], {
      stdio: 'inherit',
      env: options.env ?? process.env,
    });

    if (result.error) {
      return {
        ok: false,
        editor: spec.display,
        status: result.status,
        error: result.error.message,
      };
    }
    if (typeof result.status === 'number' && result.status !== 0) {
      return {
        ok: false,
        editor: spec.display,
        status: result.status,
        error: `Exited with status ${result.status}`,
      };
    }
    return {
      ok: true,
      editor: spec.display,
      status: result.status,
    };
  } catch (err) {
    return {
      ok: false,
      editor: spec.display,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (hadRawMode && stdin.isTTY && typeof stdin.setRawMode === 'function') {
      try {
        stdin.setRawMode(true);
      } catch {
        // Ignore if TTY closed
      }
    }
    stdin.resume();
    options.onAfterClose?.();
  }
}
