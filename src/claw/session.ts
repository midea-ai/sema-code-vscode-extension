/**
 * The single claw agent session: a fixed-id session ('__claw__') multiplexed
 * onto the window's existing SemaCore (via SemaProcessWrapper) — NOT a second
 * SemaCore. Uses the same default permission level as regular sessions
 * (systemConfig.defaultPermissionLevel, falling back to defaultConfig).
 *
 * /clear and /compact are NOT handled here — they are native sema-core commands
 * routed through processUserInput by the bridge, and core resolves which
 * history file to load from the bare sessionId.
 */
import type { SemaSession } from "sema-core";
import type { ToolPermissionResponse } from "sema-core/event";
import type { PermissionLevel } from "sema-core/types";

import type { SemaProcessWrapper } from "../core/semaProcessWrapper";
import { t } from "../webview/common/i18n/core";
import { CLAW_SESSION_ID } from "./paths";

export class ClawSession {
  private constructor(
    public readonly session: SemaSession,
    private readonly processWrapper: SemaProcessWrapper,
    public readonly permissionLevel: PermissionLevel,
  ) {}

  static async open(processWrapper: SemaProcessWrapper): Promise<ClawSession> {
    const permissionLevel = processWrapper.getDefaultPermissionLevel();
    const result = await processWrapper.createSession({
      sessionId: CLAW_SESSION_ID,
      permissionLevel,
    });
    if (!result.ok) {
      throw new Error(t('config.claw.sessionCreateFailed', { error: result.error ?? '' }));
    }
    return new ClawSession(result.session, processWrapper, permissionLevel);
  }

  processUserInput(text: string, originalInput?: string): void {
    this.session.processUserInput(text, originalInput);
  }

  interrupt(): void {
    this.session.interrupt();
  }

  respondToToolPermission(response: ToolPermissionResponse): boolean {
    return this.session.respondToToolPermission(response);
  }

  dispose(): void {
    this.processWrapper.closeSession(CLAW_SESSION_ID);
  }
}
