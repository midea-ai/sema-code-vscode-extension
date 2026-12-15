/**
 * Always-loaded, ultra-thin coordinator. Holds only the enabled flag + a
 * reference to the lazily-loaded runtime, and does lightweight fs reads for
 * `bound` status. The heavy runtime (and `qrcode`) is pulled in via dynamic
 * `import('./index')` only on enable() / startBind() — idle users pay nothing.
 *
 * Its static deps are limited to credentials-store (fs) + paths; the type-only
 * import of ClawModule is erased and does NOT load the chunk.
 */
import {
  clearCredentials,
  getActivePlatform,
  isBound,
  loadActiveClawCreds,
  saveFeishuCredentials,
  type ClawPlatform,
} from "./credentials-store";
import { peekOwnerLock } from "./owner-lock";
import {
  loadClawAutoClearIdleMinutes,
  loadClawFileTransferEnabled,
  loadClawReplyStyle,
  saveClawAutoClearIdleMinutes,
  saveClawFileTransferEnabled,
  saveClawReplyStyle,
} from "./settings";
import type { ClawModule, ClawSessionHooks } from "./index";
import type { SemaProcessWrapper } from "../core/semaProcessWrapper";

const CLAW_FILE_MCP_NAME = "claw-file";

export interface ClawStatus {
  bound: boolean;
  enabled: boolean;
  /** 当前绑定的远程平台（微信 / 飞书，二选一）；未绑定为 null。 */
  platform: ClawPlatform | null;
  /** 是否允许远程收发图片与文件（默认关闭）。 */
  fileTransferEnabled: boolean;
  /** 空闲自动清空上下文时长（分钟，0 表示永不）。 */
  autoClearIdleMinutes: number;
  /** 远程回答风格提示（留空表示不额外约束）。 */
  replyStyle: string;
}

export interface ClawEnableResult {
  ok: boolean;
  error?: string;
  occupiedBy?: { projectPath: string };
}

export interface BindEventHandlers {
  onVerifyCodeNeeded: () => void;
  onQrRefresh: (qrcodeDataUrl: string) => void;
  onResult: (r: { connected: boolean; accountId?: string; message: string }) => void;
}

export class ClawCoordinator {
  private runtime: ClawModule | null = null;
  private enabled = false;
  private pendingVerifyResolve: ((code: string) => void) | null = null;

  constructor(
    private readonly processWrapper: SemaProcessWrapper,
    private readonly workingDir: string,
    private readonly log: (m: string) => void = () => {},
    private readonly sessionHooks: ClawSessionHooks = {},
  ) {}

  getStatus(): ClawStatus {
    return {
      bound: isBound(),
      enabled: this.enabled,
      platform: getActivePlatform(),
      fileTransferEnabled: loadClawFileTransferEnabled(),
      autoClearIdleMinutes: loadClawAutoClearIdleMinutes(),
      replyStyle: loadClawReplyStyle(),
    };
  }

  /** 绑定飞书：存 appId/appSecret 并把活跃平台切到飞书（纯 fs，不触发懒载重 chunk）。 */
  bindFeishu(appId: string, appSecret: string): void {
    saveFeishuCredentials({ appId, appSecret });
  }

  /** 切换图片与文件收发开关；若 claw 正在运行，立即同步启停内置 claw-file MCP。 */
  async setFileTransferEnabled(enabled: boolean): Promise<void> {
    const prev = loadClawFileTransferEnabled();
    saveClawFileTransferEnabled(enabled);
    if (this.runtime && this.enabled) {
      try {
        await this.runtime.syncFileMcp();
      } catch (err) {
        saveClawFileTransferEnabled(prev);
        throw err;
      }
    }
  }

  /** 设置空闲自动清空上下文时长（分钟，0 表示永不）；bridge 每次入站直读，即时生效。 */
  setAutoClearIdleMinutes(minutes: number): void {
    saveClawAutoClearIdleMinutes(minutes);
  }

  /** 设置远程回答风格提示；bridge 每次入站按需比对，变更后下条消息生效。 */
  setReplyStyle(style: string): void {
    saveClawReplyStyle(style);
  }

  /**
   * 窗口激活时做一次轻量清理：若没有任何存活窗口持有 owner.lock，但用户级
   * .mcp.json 残留了上次异常退出遗留的 claw-file 项，则移除之（不触发懒载 chunk）。
   */
  async cleanupStaleFileMcp(): Promise<void> {
    if (this.enabled || peekOwnerLock()) return;
    try {
      const servers = await this.processWrapper.getMCPServerInfo();
      const stale = servers.find(
        (s) => s.config.name === CLAW_FILE_MCP_NAME && (s.scope ?? s.config.scope) === "user",
      );
      if (stale) {
        this.log(`removing stale ${CLAW_FILE_MCP_NAME} MCP entry`);
        await this.processWrapper.removeMCPServer(CLAW_FILE_MCP_NAME);
      }
    } catch (e) {
      this.log(`cleanupStaleFileMcp failed (ignored): ${String(e)}`);
    }
  }

  async enable(): Promise<ClawEnableResult> {
    if (this.enabled) return { ok: true };
    const creds = loadActiveClawCreds();
    if (!creds) return { ok: false, error: "未绑定，请先绑定微信或飞书" };

    const mod = await import("./index.js"); // lazy: loads the heavy chunk
    const runtime = new mod.ClawModule(this.processWrapper, this.workingDir, this.log, this.sessionHooks);
    this.runtime = runtime;
    const res = await runtime.enable(creds);
    if (res.ok) {
      this.enabled = true;
      return { ok: true };
    }
    this.runtime = null;
    return { ok: false, error: res.error, occupiedBy: res.occupiedBy };
  }

  async disable(): Promise<void> {
    if (this.runtime) {
      await this.runtime.disable();
      this.runtime = null;
    }
    this.enabled = false;
  }

  /** Window close / reload. No-op (beyond enabled=false) if never enabled. */
  async dispose(): Promise<void> {
    await this.disable();
  }

  /** 电脑端 chat 应答了 claw 会话的权限：清 bridge 待确认状态并把结果回传手机。 */
  notifyDesktopPermissionAnswered(selected?: string): void {
    this.runtime?.onDesktopPermissionAnswered(selected);
  }

  // --- bind flow (lazy) ------------------------------------------------------

  async startBind(): Promise<{ qrcodeDataUrl?: string; message: string; sessionKey: string }> {
    const mod = await import("./index.js");
    const r = await mod.startBind();
    return { qrcodeDataUrl: r.qrcodeDataUrl, message: r.message, sessionKey: r.sessionKey };
  }

  /** Drives the long-poll bind; reports verify-code prompt / refresh / result. */
  async waitBind(sessionKey: string, handlers: BindEventHandlers): Promise<void> {
    const mod = await import("./index.js");
    const result = await mod.waitBind(sessionKey, {
      getVerifyCode: () =>
        new Promise<string>((resolve) => {
          this.pendingVerifyResolve = resolve;
          handlers.onVerifyCodeNeeded();
        }),
      onQrRefresh: (dataUrl: string) => handlers.onQrRefresh(dataUrl),
    });
    this.pendingVerifyResolve = null;
    handlers.onResult({ connected: result.connected, accountId: result.accountId, message: result.message });
  }

  submitVerifyCode(code: string): void {
    if (this.pendingVerifyResolve) {
      this.pendingVerifyResolve(code);
      this.pendingVerifyResolve = null;
    }
  }

  unbind(): void {
    clearCredentials();
  }
}
