/**
 * The bridge between a WeChat channel and the claw agent session — a headless
 * sibling of SemaSessionWrapper: it subscribes to the same session events but,
 * instead of posting to a webview, relays the main agent's output to WeChat.
 * Only the final main-agent message of each turn is sent at idle (极简模式),
 * followed by any permission prompts / errors; a send queue keeps their order
 * stable.
 *
 * Inbound routing: /cancel → interrupt; y/n → permission answer; everything
 * else (incl. /clear, /compact, which sema-core handles natively) →
 * processUserInput. pick:option / plan:exit are out of MVP scope but
 * acknowledged so the turn never deadlocks silently.
 */
import { MAIN_AGENT_ID } from "sema-core/types";
import type {
  CompactExecData,
  InputProcessingData,
  MessageCompleteData,
  SessionErrorData,
  StateUpdateData,
  ToolPermissionRequestData,
} from "sema-core/event";

import {
  TOOL_NAME_EDIT_NOTEBOOK,
  TOOL_NAME_FETCH_URL,
  TOOL_NAME_PATCH_FILE,
  TOOL_NAME_RUN_SHELL,
  TOOL_NAME_SKILL,
  TOOL_NAME_WRITE_FILE,
} from "../utils/tool";
import type {
  AttachmentKind,
  ChannelAdapter,
  InboundAttachment,
  NormalizedMessage,
  ReplyContext,
} from "./channels/types";
import type { ClawSession } from "./session";
import {
  loadClawAutoClearIdleMinutes,
  loadClawFileTransferEnabled,
  loadClawReplyStyle,
} from "./settings";

const YES_TOKENS = new Set(["y", "yes", "是", "好", "好的", "可以", "允许", "同意", "ok", "嗯"]);
const NO_TOKENS = new Set(["n", "no", "否", "不", "不行", "拒绝", "不要"]);

/** 手机端不便打斜杠：自然语言指令 → sema-core 原生命令 的别名表（需整句精确匹配）。 */
const COMMAND_ALIASES: Record<string, string> = {
  "清除上下文": "/clear",
  "清空上下文": "/clear",
  "清理上下文": "/clear",
  "压缩上下文": "/compact",
};

interface PendingPermission {
  toolId: string;
  toolName: string;
  options: Record<string, string>;
}

interface BoundListener {
  event: string;
  fn: (data: unknown) => void;
}

const snippet = (s: string) => (s.length > 60 ? s.slice(0, 60) + "…" : s);

export class ClawBridge {
  private pendingPermission: PendingPermission | null = null;
  private activeReplyCtx: ReplyContext | null = null;
  private listeners: BoundListener[] = [];
  /** 手机端刚发来、正等待 input:processing 回响的原文；用于把它和电脑端输入区分开。 */
  private pendingPhoneInput: string | null = null;
  /** 串行发送链：保证一个 turn 内多条回复按生成顺序依次到达手机，不乱序。 */
  private sendChain: Promise<void> = Promise.resolve();
  /** 暂存本 turn 最后一段主代理文字，turn 结束（idle）时只发它（结论）。 */
  private lastMainMessage: string | null = null;
  /** 上次用户输入的时间戳（ms）；用于判断是否超过空闲自动清空阈值。 */
  private lastInputAt: number | null = null;
  /** 标记当前正在执行超时静默清空，屏蔽 session:cleared 发往手机的提示。 */
  private silentClearing = false;
  /** 当前上下文已注入过的回答风格（null 表示尚未注入）；清空/压缩后重置。 */
  private injectedReplyStyle: string | null = null;
  /** 当前上下文是否已注入过「收发图片与文件」工具说明；清空/压缩后重置。 */
  private fileToolReminderSent = false;

  constructor(
    private readonly clawSession: ClawSession,
    private readonly channel: ChannelAdapter,
    private readonly log: (m: string) => void = () => {},
    /** 远程应答权限后回调，宿主据此关闭 chat 页对应会话的权限弹窗。 */
    private readonly onPermissionResolved: () => void = () => {},
  ) {}

  start(): void {
    this.attach();
  }

  dispose(): void {
    this.detach();
    this.pendingPermission = null;
    this.activeReplyCtx = null;
    this.pendingPhoneInput = null;
    this.sendChain = Promise.resolve();
    this.lastMainMessage = null;
    this.lastInputAt = null;
    this.silentClearing = false;
    this.injectedReplyStyle = null;
    this.fileToolReminderSent = false;
  }

  /**
   * 电脑端 chat 已应答 claw 会话的权限时由宿主调用：清掉这边的待确认状态
   * （否则 pendingPermission 会一直挂着，手机端发任何消息都被挡在"请先回复 y/n"），
   * 并把同意/拒绝的结果回传手机，让远端知道电脑替它做了选择。
   */
  onDesktopPermissionAnswered(selected?: string): void {
    if (!this.pendingPermission) return;
    this.pendingPermission = null;
    const refused = !!selected && /refuse|reject|deny|no/i.test(selected);
    this.log(`permission answered on desktop selected=${selected ?? ""} -> ${refused ? "refused" : "agreed"}`);
    this.enqueueSend(refused ? "🚫 已在电脑端拒绝。" : "✅ 已在电脑端允许。");
  }

  // --- session event subscription -------------------------------------------

  private attach(): void {
    const s = this.clawSession.session;
    const add = <T>(event: string, fn: (data: T) => void) => {
      s.on<T>(event, fn);
      this.listeners.push({ event, fn: fn as (d: unknown) => void });
    };

    add<MessageCompleteData>("message:complete", (d) => {
      const isMain = d.agentId === MAIN_AGENT_ID || !d.agentId;
      this.log(`message:complete agent=${d.agentId} main=${isMain} hasTools=${d.hasToolCalls} len=${d.content?.length ?? 0}`);
      // 不逐段发：只暂存最后一段主代理文字，turn 结束（idle）时作为「结论」发出；子代理输出是内部细节，不外发。
      if (isMain && d.content?.trim()) {
        this.lastMainMessage = d.content.trim();
      }
    });

    add<InputProcessingData>("input:processing", (d) => {
      const input = (d.originalInput || d.input || "").trim();
      if (!input) return;
      // 手机自己发来的输入已在手机上可见，跳过；其余来源（电脑端 chat）回传给手机，
      // 让两端看到同一段对话。
      if (this.pendingPhoneInput !== null && input === this.pendingPhoneInput) {
        this.pendingPhoneInput = null;
        return;
      }
      // 电脑端用户发的问题始终回传手机，让两端看到同一段对话，同时刷新活跃计时。
      this.lastInputAt = Date.now();
      this.log(`echo desktop input -> phone len=${input.length}`);
      this.enqueueSend(`🖥️ ${input}`);
    });

    add<StateUpdateData>("state:update", (d) => {
      this.log(`state:update -> ${d.state}`);
      // turn 结束：把暂存的最后一段（结论）发出。
      if (d.state === "idle" && this.lastMainMessage) {
        this.enqueueSend(this.lastMainMessage);
        this.lastMainMessage = null;
      }
    });

    add<ToolPermissionRequestData>("tool:permission:request", (d) => {
      this.log(`permission:request tool=${d.toolName} options=${Object.keys(d.options).join("/")}`);
      this.pendingPermission = { toolId: d.toolId, toolName: d.toolName, options: d.options };
      const what = d.title?.trim() || d.toolName;
      this.enqueueSend(permissionPrompt(d.toolName, what));
    });

    add("session:cleared", () => {
      this.lastInputAt = null;
      this.injectedReplyStyle = null;
      this.fileToolReminderSent = false;
      if (this.silentClearing) {
        this.log("session:cleared (silent auto-clear)");
        return;
      }
      this.log("session:cleared");
      this.enqueueSend("已清空上下文。");
    });

    add<CompactExecData>("compact:exec", (d) => {
      this.log(`compact:exec before=${d.tokenBefore} after=${d.tokenCompact} rate=${d.compactRate} err=${d.errMsg ?? ""}`);
      if (d.errMsg && d.errMsg.trim()) {
        this.enqueueSend(`❌ 压缩上下文失败：${d.errMsg}`);
      } else {
        // 压缩后早期 <system-reminder> 可能被摘要丢弃，重置标记以便下条消息按需补注一次。
        this.injectedReplyStyle = null;
        this.fileToolReminderSent = false;
        this.enqueueSend("已压缩上下文。");
      }
    });

    // Out of MVP scope, but acknowledge to avoid a silent deadlock.
    add("pick:option:request", () => {
      this.enqueueSend("（远程会话暂不支持选项交互，已跳过）");
    });
    add("plan:exit:request", () => {
      this.enqueueSend("（远程会话暂不支持计划确认，已跳过）");
    });

    add<SessionErrorData>("session:error", (d) => {
      this.log(`session:error type=${d.type} msg=${d.error?.message ?? ""}`);
      this.enqueueSend(`❌ 出错了：${d.error?.message ?? d.type}`);
    });
  }

  private detach(): void {
    const s = this.clawSession.session;
    for (const { event, fn } of this.listeners) s.off(event, fn);
    this.listeners = [];
  }

  // --- inbound routing -------------------------------------------------------

  async onInbound(msg: NormalizedMessage): Promise<void> {
    this.activeReplyCtx = msg.replyCtx;
    // 手机端不便输入斜杠：把自然语言指令映射成 sema-core 原生命令（/clear、/compact）。
    const raw = msg.text.trim();
    const text = COMMAND_ALIASES[raw] ?? raw;
    this.log(`inbound: "${snippet(text)}"${text !== raw ? ` (alias of "${snippet(raw)}")` : ""} (pendingPerm=${!!this.pendingPermission})`);

    if (text === "/cancel") {
      this.clawSession.interrupt();
      this.pendingPermission = null;
      this.lastMainMessage = null;
      this.enqueueSend("已取消当前任务。");
      return;
    }

    if (this.pendingPermission) {
      const low = text.toLowerCase();
      const isYes = YES_TOKENS.has(low);
      const isNo = NO_TOKENS.has(low);
      if (isYes || isNo) {
        const opts = this.pendingPermission.options;
        const selected = isYes
          ? pickKey(opts, ["agree", "allow", "approve", "yes"])
          : pickKey(opts, ["refuse", "reject", "deny", "no"]);
        this.log(`permission answer ${isYes ? "yes" : "no"} -> selected=${selected}`);
        this.clawSession.respondToToolPermission({
          toolId: this.pendingPermission.toolId,
          toolName: this.pendingPermission.toolName,
          selected,
        });
        this.pendingPermission = null;
        this.lastInputAt = Date.now();
        // 远程已代为应答 → 关闭 chat 页对应会话的权限弹窗。
        this.onPermissionResolved();
        return; // agent resumes; subsequent message:complete events flush the rest
      }
      this.enqueueSend("请先回复 y / n 确认上一步操作。");
      return;
    }

    // Normal message → new turn. /clear and /compact are handled by sema-core
    // itself inside processUserInput (it emits session:cleared etc.).
    const isNativeSlashCmd = text === "/clear" || text === "/compact";
    const incomingFiles = msg.attachments ?? [];
    const transferEnabled =
      loadClawFileTransferEnabled() && typeof this.channel.sendAttachment === "function";

    if (isNativeSlashCmd) {
      if (text === "/compact") {
        this.lastInputAt = Date.now();
      }
      // 标记这条是手机来的，使随后的 input:processing 回响不会被再次发回手机。
      this.pendingPhoneInput = text;
      this.log(`processUserInput -> agent`);
      this.clawSession.processUserInput(text);
      return;
    }

    const idleMinutes = loadClawAutoClearIdleMinutes();
    const now = Date.now();
    if (
      idleMinutes > 0 &&
      !this.silentClearing &&
      this.lastInputAt !== null &&
      now - this.lastInputAt >= idleMinutes * 60_000
    ) {
      await this.clearSilently();
      if (this.listeners.length === 0) return;
    }
    this.lastInputAt = Date.now();

    const replyStyle = loadClawReplyStyle().trim();
    const shouldInjectStyle = replyStyle.length > 0 && this.injectedReplyStyle !== replyStyle;
    const shouldInjectFileTool = transferEnabled && !this.fileToolReminderSent;

    const { modelInput, displayText } = buildAttachmentTurnInput(
      text,
      incomingFiles,
      shouldInjectStyle ? replyStyle : null,
      shouldInjectFileTool,
    );
    if (shouldInjectStyle) this.injectedReplyStyle = replyStyle;
    if (shouldInjectFileTool) this.fileToolReminderSent = true;

    this.pendingPhoneInput = displayText;
    this.log(
      `processUserInput -> agent (files=${incomingFiles.length} len=${modelInput.length} style=${shouldInjectStyle} fileTool=${shouldInjectFileTool})`,
    );
    this.clawSession.processUserInput(modelInput, displayText);
  }

  /**
   * 距离上次输入超过设定时长时，在发送新消息前先静默执行 /clear：
   * - 不回显 /clear、不向手机发送「已清空上下文。」提示；
   * - 等 session:cleared 触发并让出一个 tick，确保 sema-core 完成 clearAllState() 后再继续。
   */
  private clearSilently(): Promise<void> {
    return new Promise<void>((resolve) => {
      const s = this.clawSession.session;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        s.off("session:cleared", onCleared);
        this.silentClearing = false;
        resolve();
      };
      const onCleared = () => {
        setTimeout(finish, 0);
      };
      const timer = setTimeout(finish, 3000);
      this.silentClearing = true;
      this.lastInputAt = null;
      this.pendingPhoneInput = "/clear";
      s.on("session:cleared", onCleared);
      this.log("auto-clear triggered (idle timeout)");
      this.clawSession.processUserInput("/clear");
    });
  }

  /**
   * 供内置 `claw-file` MCP 工具调用：复用活跃 replyCtx 与串行 sendChain，
   * 保证图片/文件与文字回复按生成顺序发出，并把真实发送成败回传给 Agent。
   */
  sendAttachmentFromTool(params: {
    filePath: string;
    kind: AttachmentKind;
    fileName: string;
  }): Promise<void> {
    const replyCtx = this.activeReplyCtx;
    if (!replyCtx) {
      return Promise.reject(new Error("当前没有活跃的远程会话上下文，请先在远程聊天发送一条消息以激活会话。"));
    }
    const sendAttachment = this.channel.sendAttachment?.bind(this.channel);
    if (!sendAttachment) {
      return Promise.reject(new Error("当前远程渠道暂不支持发送图片或文件。"));
    }
    const task = this.sendChain.then(() =>
      sendAttachment({
        filePath: params.filePath,
        kind: params.kind,
        fileName: params.fileName,
        replyCtx,
      }),
    );
    // 失败只拒绝给当前 MCP 调用方，不污染后续文字消息的发送队列。
    this.sendChain = task.catch(() => undefined);
    return task;
  }

  // --- outbound --------------------------------------------------------------

  /** 按调用顺序串行发送，避免一个 turn 的多条回复在网络上乱序到达。 */
  private enqueueSend(text: string): void {
    this.sendChain = this.sendChain.then(() => this.safeSend(text));
  }

  private async safeSend(text: string): Promise<void> {
    if (!this.activeReplyCtx) {
      this.log("safeSend: no active replyCtx, dropping message");
      return;
    }
    try {
      await this.channel.send({ text, replyCtx: this.activeReplyCtx });
    } catch (e) {
      this.log(`channel.send failed: ${String(e)}`);
    }
  }
}

/** 按工具类型给出区分化的权限询问文案（文件编辑 / 终端 / Skill / MCP / Fetch / 其它）。 */
function permissionPrompt(toolName: string, what: string): string {
  let head: string;
  if (
    toolName === TOOL_NAME_WRITE_FILE ||
    toolName === TOOL_NAME_PATCH_FILE ||
    toolName === TOOL_NAME_EDIT_NOTEBOOK
  ) {
    head = `📝 是否允许修改文件：${what}？`;
  } else if (toolName === TOOL_NAME_RUN_SHELL) {
    head = `💻 是否允许执行终端命令：${what}？`;
  } else if (toolName === TOOL_NAME_SKILL) {
    head = `🧩 是否允许运行 Skill：${what}？`;
  } else if (toolName.startsWith("mcp__")) {
    head = `🔌 是否允许调用 MCP 工具：${what}？`;
  } else if (toolName === TOOL_NAME_FETCH_URL) {
    head = `🌐 是否允许访问网页：${what}？`;
  } else {
    head = `⚠️ 是否允许执行：${what}？`;
  }
  return `${head}\n回复 y 允许（仅此次） / n 拒绝`;
}

/** Pick the first present option key from a preference list, else first key. */
function pickKey(options: Record<string, string>, preferred: string[]): string {
  for (const k of preferred) {
    if (k in options) return k;
  }
  return Object.keys(options)[0] ?? "agree";
}

/**
 * 组装带文件引用 / 远程发送指引的输入：
 * - 远程收到的图片与文件已落盘在 `<项目>/.sema/claw/`，不再转成 InputImageAttachment
 *   （避免在 `~/.sema/attachments/` 重复存一份且附件无法退场），而是以 `@"<文件路径>"`
 *   文本引用传入，由 sema-core 的文件引用机制（ViewFile）按需注入并正常参与上下文退场；
 * - displayText 作为 originalInput，VS Code 聊天气泡也会把 `@"<文件路径>"` 渲染成可点击文件芯片。
 */
function buildAttachmentTurnInput(
  text: string,
  incomingFiles: InboundAttachment[],
  replyStyleToInject: string | null,
  includeFileToolReminder: boolean,
): { modelInput: string; displayText: string } {
  const fileRefs = incomingFiles.map((item) => `@"${item.filePath}"`).join(" ");

  const displayText = fileRefs
    ? (text ? `${text} ${fileRefs}` : fileRefs)
    : text;

  const reminderLines: string[] = [];
  if (replyStyleToInject) {
    reminderLines.push(replyStyleToInject);
  }
  if (includeFileToolReminder) {
    reminderLines.push(
      '若用户要求发送图片或文件，必须调用 MCP 工具 `mcp__claw-file__send_file`（传入本地文件绝对路径）发送，不要只回复文字或文件路径。若当前工具列表中没有该工具，先调用 `load_tools` 加载 `["mcp__claw-file__send_file"]` 再调用。',
    );
  }

  const basePrompt = fileRefs
    ? (text ? `${text} ${fileRefs}` : `${fileRefs} 请查看并分析我发送的文件或图片。`)
    : text;
  const modelInput =
    reminderLines.length > 0
      ? `${basePrompt}\n\n<system-reminder>\n${reminderLines.join("\n")}\n</system-reminder>`
      : basePrompt;

  return { modelInput, displayText };
}
