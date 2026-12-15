/**
 * WeChat ChannelAdapter: long-poll inbound via the poller, consolidated text
 * and attachment (image / file) outbound via sendMessage + CDN upload.
 *
 * When fileTransferEnabled is off (default), inbound image/file items are
 * ignored and behavior stays 100% text-only.
 */
import fs from "node:fs";

import { notifyStart, notifyStop, sendMessage } from "./vendor/api";
import {
  downloadFileFromWeixin,
  formatErrorDetail,
  uploadFileToWeixin,
} from "./vendor/cdn";
import {
  MessageItemType,
  MessageState,
  MessageType,
  UploadMediaType,
} from "./vendor/types";
import type { MessageItem, SendMessageReq, WeixinMessage } from "./vendor/types";
import { generateId } from "./vendor/random";
import { runPoller } from "./poller";
import { extractWeixinMessage, type WeixinAttachmentRef } from "./normalize";
import { MAX_INBOUND_FILE_BYTES, saveInboundAttachment } from "../attachments";
import { loadClawFileTransferEnabled } from "../../settings";
import type {
  ChannelAdapter,
  InboundAttachment,
  NormalizedMessage,
  OutboundAttachment,
  OutboundMessage,
  WeChatCreds,
} from "../types";

export class WeChatAdapter implements ChannelAdapter {
  private abort?: AbortController;
  private pollPromise?: Promise<void>;
  private inboundQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly creds: WeChatCreds,
    private readonly workingDir: string,
    private readonly log: (m: string) => void = () => {},
  ) {}

  async start(onInbound: (m: NormalizedMessage) => void): Promise<void> {
    this.abort = new AbortController();
    this.inboundQueue = Promise.resolve();
    try {
      await notifyStart({ baseUrl: this.creds.baseUrl, token: this.creds.token });
    } catch (e) {
      this.log(`notifyStart failed (ignored): ${String(e)}`);
    }
    this.pollPromise = runPoller({
      baseUrl: this.creds.baseUrl,
      token: this.creds.token,
      abortSignal: this.abort.signal,
      log: this.log,
      onMessage: (msg) => {
        // 异步串行处理：下载附件不阻塞 getUpdates 长轮询，同时保证连续消息（如图+文）按收到顺序交给 bridge。
        this.inboundQueue = this.inboundQueue
          .then(() => this.handleIncomingMessage(msg, onInbound))
          .catch((e) => this.log(`handleIncomingMessage error: ${String(e)}`));
      },
    });
  }

  private async handleIncomingMessage(
    msg: WeixinMessage,
    onInbound: (m: NormalizedMessage) => void,
  ): Promise<void> {
    if (this.abort?.signal.aborted) return;
    const from = msg.from_user_id ?? "?";
    // Only forward inbound USER messages; ignore our own BOT echoes.
    if (msg.message_type !== undefined && msg.message_type !== MessageType.USER) {
      this.log(`skip non-user msg type=${msg.message_type} from=${from}`);
      return;
    }

    const extracted = extractWeixinMessage(msg);
    if (!extracted) {
      this.log(`skip msg (empty) from=${from} items=${msg.item_list?.length ?? 0}`);
      return;
    }

    const fileTransferEnabled = loadClawFileTransferEnabled();
    if (!fileTransferEnabled) {
      if (!extracted.text) {
        this.log(`skip msg (no text; file transfer disabled) from=${from} items=${msg.item_list?.length ?? 0}`);
        return;
      }
      this.log(`inbound from=${from}: "${extracted.text.length > 60 ? extracted.text.slice(0, 60) + "…" : extracted.text}"`);
      onInbound({
        text: extracted.text,
        fromUserId: extracted.fromUserId,
        replyCtx: extracted.replyCtx,
      });
      return;
    }

    const downloaded: InboundAttachment[] = [];
    const failedNames: string[] = [];
    for (const ref of extracted.attachmentRefs) {
      try {
        const saved = await this.downloadAndSaveAttachment(ref);
        downloaded.push(saved);
        this.log(`inbound attachment saved kind=${saved.kind} size=${saved.size} path=${saved.filePath}`);
      } catch (err) {
        const label = ref.fileName || (ref.kind === "image" ? "图片" : "文件");
        const detail = formatErrorDetail(err);
        failedNames.push(`${label}（${detail}）`);
        this.log(`inbound attachment download failed (${label}): ${detail}`);
      }
    }

    if (failedNames.length > 0) {
      try {
        await this.send({
          text: `⚠️ 接收文件失败：${failedNames.join("；")}`,
          replyCtx: extracted.replyCtx,
        });
      } catch (e) {
        this.log(`send download-error notice failed: ${String(e)}`);
      }
    }

    if (!extracted.text && downloaded.length === 0) {
      return;
    }

    const failureNote =
      failedNames.length > 0 ? `[部分附件下载失败，未收到：${failedNames.join("；")}]` : "";
    const inboundText = failureNote
      ? extracted.text
        ? `${extracted.text}\n\n${failureNote}`
        : failureNote
      : extracted.text;

    this.log(
      `inbound from=${from}: text=${inboundText.length}ch attachments=${downloaded.length}` +
        (failedNames.length > 0 ? ` failed=${failedNames.length}` : ""),
    );
    onInbound({
      text: inboundText,
      fromUserId: extracted.fromUserId,
      replyCtx: extracted.replyCtx,
      attachments: downloaded.length > 0 ? downloaded : undefined,
    });
  }

  private async downloadAndSaveAttachment(ref: WeixinAttachmentRef): Promise<InboundAttachment> {
    const buf = await downloadFileFromWeixin({
      cdnRef: ref.cdnRef,
      fallbackAesKeyHex: ref.fallbackAesKeyHex,
      maxBytes: MAX_INBOUND_FILE_BYTES,
    });
    return saveInboundAttachment({
      workingDir: this.workingDir,
      kind: ref.kind,
      buffer: buf,
      fileName: ref.fileName,
    });
  }

  async stop(): Promise<void> {
    this.abort?.abort();
    try {
      await this.pollPromise;
    } catch {
      /* poller exits on abort */
    }
    try {
      await notifyStop({ baseUrl: this.creds.baseUrl, token: this.creds.token });
    } catch (e) {
      this.log(`notifyStop failed (ignored): ${String(e)}`);
    }
  }

  async send(out: OutboundMessage): Promise<void> {
    await this.sendItem(
      { type: MessageItemType.TEXT, text_item: { text: out.text } },
      out.replyCtx,
      "text",
    );
  }

  async sendAttachment(out: OutboundAttachment): Promise<void> {
    const plaintext = fs.readFileSync(out.filePath);
    if (plaintext.length === 0) {
      throw new Error("无法发送 0 字节空文件");
    }

    const uploaded = await uploadFileToWeixin({
      baseUrl: this.creds.baseUrl,
      token: this.creds.token,
      toUserId: out.replyCtx.toUserId,
      uploadType: out.kind === "image" ? UploadMediaType.IMAGE : UploadMediaType.FILE,
      plaintext,
    });

    const item: MessageItem =
      out.kind === "image"
        ? {
            type: MessageItemType.IMAGE,
            image_item: {
              media: {
                encrypt_query_param: uploaded.downloadEncryptedQueryParam,
                aes_key: uploaded.aesKeyBase64,
                encrypt_type: 1,
              },
              mid_size: uploaded.fileSizeCiphertext,
            },
          }
        : {
            type: MessageItemType.FILE,
            file_item: {
              media: {
                encrypt_query_param: uploaded.downloadEncryptedQueryParam,
                aes_key: uploaded.aesKeyBase64,
                encrypt_type: 1,
              },
              file_name: out.fileName,
              len: String(uploaded.fileSize),
            },
          };

    await this.sendItem(item, out.replyCtx, `${out.kind}:${out.fileName}`);
  }

  private async sendItem(
    item: MessageItem,
    replyCtx: OutboundMessage["replyCtx"],
    label: string,
  ): Promise<void> {
    // 对齐官方 bot 发送协议：必须带 message_type=BOT / message_state=FINISH / client_id，
    // 否则服务器会接收（返回空响应）却不把消息投递给用户。
    const clientId = generateId("sema-claw");
    const body: SendMessageReq = {
      msg: {
        from_user_id: "",
        to_user_id: replyCtx.toUserId,
        client_id: clientId,
        message_type: MessageType.BOT,
        message_state: MessageState.FINISH,
        item_list: [item],
        context_token: replyCtx.contextToken ?? undefined,
      },
    };
    const raw = await sendMessage({ baseUrl: this.creds.baseUrl, token: this.creds.token, body });
    this.log(
      `sendMessage(${label}) to=${replyCtx.toUserId} ctxToken=${replyCtx.contextToken ? "yes" : "MISSING"} resp=${raw || "(empty)"}`,
    );
  }
}
