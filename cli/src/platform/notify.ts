export const TERMINAL_BEL = '\x07';

/** Default elapsed duration (ms) above which a completed turn triggers a terminal bell. */
export const DEFAULT_NOTIFY_DURATION_MS = 5000;

export interface TurnNotifyCheckOptions {
  readonly enabled: boolean;
  readonly durationMs: number;
  readonly thresholdMs?: number;
  readonly replayMode?: boolean;
}

export interface PermissionNotifyCheckOptions {
  readonly enabled: boolean;
  readonly replayMode?: boolean;
}

export interface BellWritableStream {
  readonly isTTY?: boolean;
  write(chunk: string): unknown;
}

export function shouldNotifyOnTurnComplete(
  options: TurnNotifyCheckOptions,
): boolean {
  if (!options.enabled || options.replayMode) return false;
  const threshold = options.thresholdMs ?? DEFAULT_NOTIFY_DURATION_MS;
  return options.durationMs >= threshold;
}

export function shouldNotifyOnPermissionRequest(
  options: PermissionNotifyCheckOptions,
): boolean {
  if (!options.enabled || options.replayMode) return false;
  return true;
}

/**
 * Emits a terminal BEL (`\x07`) alert when stdout is a TTY.
 */
export function sendTerminalBell(
  stream: BellWritableStream = process.stdout,
): boolean {
  if (!stream?.isTTY) return false;
  try {
    stream.write(TERMINAL_BEL);
    return true;
  } catch {
    return false;
  }
}
