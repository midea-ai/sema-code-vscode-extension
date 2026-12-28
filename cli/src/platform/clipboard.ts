import { spawn } from 'node:child_process';
import type { SessionSnapshot } from '../session/types.js';

export interface ClipboardCommand {
  readonly command: string;
  readonly args: readonly string[];
}

export type ClipboardWriteResult =
  | { readonly ok: true; readonly method: string }
  | { readonly ok: false; readonly error: string };

/**
 * Returns candidate native clipboard commands for the given OS/environment.
 */
export function getClipboardCommands(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): readonly ClipboardCommand[] {
  if (platform === 'darwin') {
    return [{ command: 'pbcopy', args: [] }];
  }
  if (platform === 'win32') {
    return [{ command: 'clip', args: [] }];
  }

  const x11Commands: ClipboardCommand[] = [
    { command: 'xclip', args: ['-selection', 'clipboard'] },
    { command: 'xsel', args: ['--clipboard', '--input'] },
  ];
  const waylandCommand: ClipboardCommand = { command: 'wl-copy', args: [] };

  if (env.WAYLAND_DISPLAY) {
    return [waylandCommand, ...x11Commands];
  }
  return [...x11Commands, waylandCommand];
}

function tryWriteWithCommand(
  cmd: ClipboardCommand,
  text: string,
  timeoutMs: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };

    let child;
    try {
      child = spawn(cmd.command, [...cmd.args], {
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true,
      });
    } catch {
      finish(false);
      return;
    }

    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Ignore kill errors
      }
      finish(false);
    }, timeoutMs);

    child.once('error', () => finish(false));
    child.once('close', (code) => finish(code === 0));

    try {
      child.stdin?.on('error', () => finish(false));
      child.stdin?.end(text, 'utf8');
    } catch {
      finish(false);
    }
  });
}

/**
 * Writes text to the system clipboard using platform-native CLI utilities.
 */
export async function writeClipboard(
  text: string,
  options?: {
    readonly platform?: NodeJS.Platform;
    readonly env?: NodeJS.ProcessEnv;
    readonly timeoutMs?: number;
  },
): Promise<ClipboardWriteResult> {
  const candidates = getClipboardCommands(options?.platform, options?.env);
  const timeoutMs = options?.timeoutMs ?? 3000;

  for (const cmd of candidates) {
    const ok = await tryWriteWithCommand(cmd, text, timeoutMs);
    if (ok) {
      return { ok: true, method: cmd.command };
    }
  }

  const tried = candidates.map((c) => c.command).join(', ');
  return {
    ok: false,
    error: `No available clipboard tool succeeded (tried: ${tried})`,
  };
}

/**
 * Finds the most recent non-empty assistant reply in the session snapshot.
 */
export function getLatestAssistantReply(
  snapshot: SessionSnapshot,
): string | null {
  const allBlocks = [...snapshot.committedBlocks, ...snapshot.liveBlocks];
  for (let i = allBlocks.length - 1; i >= 0; i -= 1) {
    const block = allBlocks[i];
    if (block.kind === 'assistant' && block.text.trim().length > 0) {
      return block.text;
    }
  }
  return null;
}
