/**
 * Filesystem paths for the claw module's own state under ~/.sema/claw.
 *
 * We resolve the root via sema-core's getSemaRootDir, so claw's state sits next
 * to sema-core's (honoring the SEMA_ROOT env override). We do NOT replicate
 * sema-core's history file naming: loading the claw session is done by passing
 * the bare sessionId ('__claw__') to createSession, and /clear is a native core
 * command — core resolves the actual (date-prefixed) history file itself.
 */
import path from "node:path";
import { SemaProcessWrapper } from "../core/semaProcessWrapper";

/** Fixed sessionId for the single claw agent session. */
export const CLAW_SESSION_ID = "__claw__";

/** ~/.sema/claw — claw's own state dir (lock, credentials, cursors). */
export function clawDir(): string {
  return path.join(SemaProcessWrapper.getSemaRootDir(), "claw");
}

export function ownerLockPath(): string {
  return path.join(clawDir(), "owner.lock");
}

export function credentialsDir(): string {
  return path.join(clawDir(), "credentials");
}

/** ~/.sema/claw/settings.json — claw 自身的轻量偏好（如信息显示详略档位）。 */
export function clawSettingsPath(): string {
  return path.join(clawDir(), "settings.json");
}

export function credentialsIndexPath(): string {
  return path.join(credentialsDir(), "index.json");
}

/** ~/.sema/claw/feishu.json — 飞书应用凭证（appId / appSecret）。 */
export function feishuCredentialsPath(): string {
  return path.join(clawDir(), "feishu.json");
}

/** ~/.sema/claw/active.json — 当前绑定的远程平台（wechat / feishu，二选一）。 */
export function activePlatformPath(): string {
  return path.join(clawDir(), "active.json");
}

export function cursorsDir(): string {
  return path.join(clawDir(), "cursors");
}

/** <项目>/.sema/claw — 远程收到的图片与文件落盘目录（不改原文件名）。 */
export function projectClawDir(workingDir: string): string {
  return path.join(workingDir, ".sema", "claw");
}
