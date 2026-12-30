import { spawn } from 'node:child_process';
import type { SessionSnapshot } from '../session/types.js';

export type SupportedImageMediaType =
  | 'image/png'
  | 'image/jpeg'
  | 'image/gif'
  | 'image/webp';

export interface ClipboardImageData {
  readonly data: string;
  readonly mediaType: SupportedImageMediaType;
  readonly bytes: number;
}

export type ClipboardImageReadResult =
  | { readonly ok: true; readonly image: ClipboardImageData }
  | {
      readonly ok: false;
      readonly reason: 'no_image' | 'error';
      readonly error?: string;
    };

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

function runCommandCaptureBuffer(
  command: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<{ readonly ok: boolean; readonly stdout: Buffer; readonly stderr: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const chunks: Buffer[] = [];
    const errChunks: Buffer[] = [];

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok,
        stdout: Buffer.concat(chunks),
        stderr: Buffer.concat(errChunks).toString('utf8'),
      });
    };

    let child;
    try {
      child = spawn(command, [...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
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

    child.stdout?.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      errChunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    });
    child.once('error', () => finish(false));
    child.once('close', (code) => finish(code === 0));
  });
}

const DARWIN_JXA_READ_IMAGE = [
  "ObjC.import('AppKit');",
  'var pb = $.NSPasteboard.generalPasteboard;',
  'var candidates = [',
  "  ['public.png', 'image/png'],",
  "  ['public.jpeg', 'image/jpeg'],",
  "  ['com.compuserve.gif', 'image/gif'],",
  "  ['org.webmproject.webp', 'image/webp']",
  '];',
  'var out = "";',
  'for (var i = 0; i < candidates.length; i++) {',
  '  var d = pb.dataForType(candidates[i][0]);',
  '  if (d && !d.isNil() && d.length > 0) {',
  '    out = candidates[i][1] + "\\n" + ObjC.unwrap(d.base64EncodedStringWithOptions(0));',
  '    break;',
  '  }',
  '}',
  'if (!out) {',
  "  var tiff = pb.dataForType('public.tiff');",
  '  if (tiff && !tiff.isNil() && tiff.length > 0) {',
  '    var rep = $.NSBitmapImageRep.imageRepWithData(tiff);',
  '    if (rep && !rep.isNil()) {',
  '      var png = rep.representationUsingTypeProperties(4, $({}));',
  '      if (png && !png.isNil() && png.length > 0) {',
  '        out = "image/png\\n" + ObjC.unwrap(png.base64EncodedStringWithOptions(0));',
  '      }',
  '    }',
  '  }',
  '}',
  'out;',
].join('\n');

const WIN32_PS_READ_IMAGE = [
  'Add-Type -AssemblyName System.Windows.Forms;',
  'Add-Type -AssemblyName System.Drawing;',
  '$img = [System.Windows.Forms.Clipboard]::GetImage();',
  'if ($null -eq $img) { exit 2 }',
  '$ms = New-Object System.IO.MemoryStream;',
  '$img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png);',
  '[Convert]::ToBase64String($ms.ToArray())',
].join(' ');

function isSupportedImageMediaType(
  value: string,
): value is SupportedImageMediaType {
  return (
    value === 'image/png' ||
    value === 'image/jpeg' ||
    value === 'image/gif' ||
    value === 'image/webp'
  );
}

/**
 * Reads an image from the system clipboard using platform-native tools.
 */
export async function readClipboardImage(options?: {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}): Promise<ClipboardImageReadResult> {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const timeoutMs = options?.timeoutMs ?? 5000;

  if (platform === 'darwin') {
    const jxa = await runCommandCaptureBuffer(
      'osascript',
      ['-l', 'JavaScript', '-e', DARWIN_JXA_READ_IMAGE],
      timeoutMs,
    );
    if (jxa.ok) {
      const text = jxa.stdout.toString('utf8').trim();
      if (!text) {
        return { ok: false, reason: 'no_image' };
      }
      const nl = text.indexOf('\n');
      if (nl > 0) {
        const mediaType = text.slice(0, nl).trim();
        const b64 = text.slice(nl + 1).replace(/\s+/g, '');
        if (isSupportedImageMediaType(mediaType) && b64.length > 0) {
          const bytes = Buffer.from(b64, 'base64').length;
          return {
            ok: true,
            image: { data: b64, mediaType, bytes },
          };
        }
      }
      return { ok: false, reason: 'no_image' };
    }

    // Fallback to pngpaste if osascript failed
    const pngpaste = await runCommandCaptureBuffer('pngpaste', ['-'], timeoutMs);
    if (pngpaste.ok && pngpaste.stdout.length > 0) {
      return {
        ok: true,
        image: {
          data: pngpaste.stdout.toString('base64'),
          mediaType: 'image/png',
          bytes: pngpaste.stdout.length,
        },
      };
    }
    return {
      ok: false,
      reason: 'no_image',
      error: jxa.stderr.trim() || undefined,
    };
  }

  if (platform === 'win32') {
    const ps = await runCommandCaptureBuffer(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', WIN32_PS_READ_IMAGE],
      timeoutMs,
    );
    if (ps.ok) {
      const b64 = ps.stdout.toString('utf8').replace(/\s+/g, '');
      if (b64.length > 0) {
        const bytes = Buffer.from(b64, 'base64').length;
        return {
          ok: true,
          image: { data: b64, mediaType: 'image/png', bytes },
        };
      }
    }
    return { ok: false, reason: 'no_image' };
  }

  // Linux: try Wayland or X11 image MIME types in order
  const mimeTypes: readonly SupportedImageMediaType[] = [
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
  ];
  const tryWayland = Boolean(env.WAYLAND_DISPLAY);

  for (const mediaType of mimeTypes) {
    const cmds: ClipboardCommand[] = tryWayland
      ? [
          { command: 'wl-paste', args: ['--no-newline', '--type', mediaType] },
          {
            command: 'xclip',
            args: ['-selection', 'clipboard', '-t', mediaType, '-o'],
          },
        ]
      : [
          {
            command: 'xclip',
            args: ['-selection', 'clipboard', '-t', mediaType, '-o'],
          },
          { command: 'wl-paste', args: ['--no-newline', '--type', mediaType] },
        ];

    for (const cmd of cmds) {
      const res = await runCommandCaptureBuffer(
        cmd.command,
        cmd.args,
        timeoutMs,
      );
      if (res.ok && res.stdout.length > 0) {
        return {
          ok: true,
          image: {
            data: res.stdout.toString('base64'),
            mediaType,
            bytes: res.stdout.length,
          },
        };
      }
    }
  }

  return { ok: false, reason: 'no_image' };
}

/**
 * Reads plain text from the system clipboard using platform-native tools.
 */
export async function readClipboardText(options?: {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}): Promise<string | null> {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const timeoutMs = options?.timeoutMs ?? 3000;

  const candidates: ClipboardCommand[] =
    platform === 'darwin'
      ? [{ command: 'pbpaste', args: [] }]
      : platform === 'win32'
        ? [
            {
              command: 'powershell',
              args: ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard'],
            },
          ]
        : env.WAYLAND_DISPLAY
          ? [
              { command: 'wl-paste', args: ['--no-newline'] },
              { command: 'xclip', args: ['-selection', 'clipboard', '-o'] },
              { command: 'xsel', args: ['--clipboard', '--output'] },
            ]
          : [
              { command: 'xclip', args: ['-selection', 'clipboard', '-o'] },
              { command: 'xsel', args: ['--clipboard', '--output'] },
              { command: 'wl-paste', args: ['--no-newline'] },
            ];

  for (const cmd of candidates) {
    const res = await runCommandCaptureBuffer(cmd.command, cmd.args, timeoutMs);
    if (res.ok) {
      return res.stdout.toString('utf8');
    }
  }
  return null;
}
