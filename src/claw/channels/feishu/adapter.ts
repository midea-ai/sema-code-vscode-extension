/**
 * 飞书 ChannelAdapter：用官方 SDK 的 WSClient 起长连接收事件（无需公网回调），
 * 用 Client 发送整段文本回复及图片/文件附件。与微信 adapter 对等——只是接入方式不同，
 * bridge / session / claw-file MCP 完全复用。
 *
 * start          : WSClient.start({eventDispatcher}) 订阅 im.message.receive_v1
 * stop           : WSClient.close({force}) 断长连接（停心跳 / 停重连 / 关 socket）
 * send           : client.im.message.create，receive_id_type='chat_id'
 * sendAttachment : im.image.create / im.file.create 上传后发 msg_type='image' | 'file'
 *
 * 回调里把异步下载与入站路由丢到后台（立刻返回），满足飞书长连接「消息需 3 秒内处理」的要求。
 */
import fs from "node:fs";
import path from "node:path";
import type { Readable } from "node:stream";
import * as Lark from "@larksuiteoapi/node-sdk";

import {
  extractFeishuMessage,
  type FeishuAttachmentRef,
  type FeishuReceiveData,
} from "./normalize";
import { MAX_INBOUND_FILE_BYTES, saveInboundAttachment } from "../attachments";
import { loadClawFileTransferEnabled } from "../../settings";
import type {
  ChannelAdapter,
  FeishuCreds,
  InboundAttachment,
  NormalizedMessage,
  OutboundAttachment,
  OutboundMessage,
} from "../types";

const snippet = (s: string) => (s.length > 60 ? s.slice(0, 60) + "…" : s);

/** 超过此长度才用交互卡片渲染 markdown；短消息（工具通知 / 权限询问 / 路径）走纯文本，更轻。 */
const CARD_LENGTH_THRESHOLD = 200;

/** 飞书 im.file.create 接口单文件上限 30 MB，im.image.create 上限 10 MB。 */
export const FEISHU_MAX_FILE_BYTES = 30 * 1024 * 1024;
const FEISHU_MAX_IMAGE_BYTES = 10 * 1024 * 1024;

type FeishuFileType = "opus" | "mp4" | "pdf" | "doc" | "xls" | "ppt" | "stream";

function mapFeishuFileType(fileName: string): FeishuFileType {
  const ext = path.extname(fileName).toLowerCase();
  switch (ext) {
    case ".opus":
      return "opus";
    case ".mp4":
      return "mp4";
    case ".pdf":
      return "pdf";
    case ".doc":
    case ".docx":
      return "doc";
    case ".xls":
    case ".xlsx":
      return "xls";
    case ".ppt":
    case ".pptx":
      return "ppt";
    default:
      return "stream";
  }
}

export class FeishuAdapter implements ChannelAdapter {
  private wsClient?: Lark.WSClient;
  private client?: Lark.Client;
  private inboundQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly creds: FeishuCreds,
    private readonly workingDir: string,
    private readonly log: (m: string) => void = () => {},
  ) {}

  async start(onInbound: (m: NormalizedMessage) => void): Promise<void> {
    const base = { appId: this.creds.appId, appSecret: this.creds.appSecret };
    this.client = new Lark.Client(base);
    this.wsClient = new Lark.WSClient({ ...base, loggerLevel: Lark.LoggerLevel.info });
    this.inboundQueue = Promise.resolve();

    const dispatcher = new Lark.EventDispatcher({}).register({
      "im.message.receive_v1": async (data: unknown) => {
        // 非阻塞串行排队：回调立刻返回（满足飞书 3s 限制），同时保证连续消息（如图+文）按收到顺序交给 bridge。
        this.inboundQueue = this.inboundQueue
          .then(() => this.handleIncomingMessage(data as FeishuReceiveData, onInbound))
          .catch((e) => this.log(`handleIncomingMessage error: ${String(e)}`));
      },
    });

    this.wsClient.start({ eventDispatcher: dispatcher });
    this.log("feishu ws client started");
  }

  private async handleIncomingMessage(
    data: FeishuReceiveData,
    onInbound: (m: NormalizedMessage) => void,
  ): Promise<void> {
    if (!this.client) return;
    const extracted = extractFeishuMessage(data);
    if (!extracted) {
      this.log(
        `skip feishu msg (non-p2p / unsupported type=${data.message?.message_type ?? "?"})`,
      );
      return;
    }

    const fileTransferEnabled = loadClawFileTransferEnabled();
    if (!fileTransferEnabled) {
      if (!extracted.text) {
        this.log(
          `skip feishu msg (no text; file transfer disabled) from=${extracted.fromUserId} type=${data.message?.message_type ?? "?"}`,
        );
        return;
      }
      this.log(`inbound from=${extracted.fromUserId}: "${snippet(extracted.text)}"`);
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
        this.log(
          `inbound feishu attachment saved kind=${saved.kind} size=${saved.size} path=${saved.filePath}`,
        );
      } catch (err) {
        const label = ref.fileName || (ref.kind === "image" ? "图片" : "文件");
        const detail = formatFeishuError(err);
        failedNames.push(`${label}（${detail}）`);
        this.log(`inbound feishu attachment download failed (${label}): ${detail}`);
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
      `inbound from=${extracted.fromUserId}: text=${inboundText.length}ch attachments=${downloaded.length}` +
        (failedNames.length > 0 ? ` failed=${failedNames.length}` : ""),
    );
    onInbound({
      text: inboundText,
      fromUserId: extracted.fromUserId,
      replyCtx: extracted.replyCtx,
      attachments: downloaded.length > 0 ? downloaded : undefined,
    });
  }

  private async downloadAndSaveAttachment(ref: FeishuAttachmentRef): Promise<InboundAttachment> {
    if (!this.client) {
      throw new Error("飞书客户端未启动");
    }
    const res = await this.client.im.messageResource.get({
      path: {
        message_id: ref.messageId,
        file_key: ref.fileKey,
      },
      params: {
        type: ref.resourceType,
      },
    });
    const stream = res.getReadableStream();
    const buffer = await readStreamWithLimit(stream, MAX_INBOUND_FILE_BYTES);
    return saveInboundAttachment({
      workingDir: this.workingDir,
      kind: ref.kind,
      buffer,
      fileName: ref.fileName,
    });
  }

  async stop(): Promise<void> {
    try {
      this.wsClient?.close({ force: true });
    } catch (e) {
      this.log(`ws close failed: ${String(e)}`);
    }
    this.wsClient = undefined;
    this.client = undefined;
  }

  async send(out: OutboundMessage): Promise<void> {
    if (!this.client) {
      this.log("send: no client (not started)");
      return;
    }
    // 长回复用交互卡片渲染 markdown（加粗 / 列表 / 链接 / 行内代码等）；
    // 短消息用纯文本，避免短通知被包成偏重的卡片。
    const useCard = out.text.length > CARD_LENGTH_THRESHOLD;
    try {
      const res = await this.client.im.message.create({
        params: { receive_id_type: "chat_id" },
        data: {
          receive_id: out.replyCtx.toUserId,
          msg_type: useCard ? "interactive" : "text",
          content: useCard
            ? JSON.stringify(buildMarkdownCard(out.text))
            : JSON.stringify({ text: out.text }),
        },
      });
      if (res?.code && res.code !== 0) {
        this.log(`feishu send returned code=${res.code} msg=${res.msg ?? ""}`);
      } else {
        this.log(`sendMessage to=${out.replyCtx.toUserId} len=${out.text.length} card=${useCard}`);
      }
    } catch (e) {
      this.log(`feishu send failed: ${formatFeishuError(e)}`);
    }
  }

  async sendAttachment(out: OutboundAttachment): Promise<void> {
    if (!this.client) {
      throw new Error("飞书客户端未启动");
    }
    const stat = fs.statSync(out.filePath);
    if (stat.size === 0) {
      throw new Error("无法发送 0 字节空文件");
    }

    try {
      if (out.kind === "image") {
        if (stat.size > FEISHU_MAX_IMAGE_BYTES) {
          throw new Error("飞书图片大小不能超过 10 MB，请压缩后重试或改用 type='file' 发送");
        }
        const uploaded = await this.client.im.image.create({
          data: {
            image_type: "message",
            image: fs.createReadStream(out.filePath),
          },
        });
        const imageKey = uploaded?.image_key;
        if (!imageKey) {
          throw new Error("飞书图片上传未返回 image_key（请确认应用已开通 im:resource 权限）");
        }
        const res = await this.client.im.message.create({
          params: { receive_id_type: "chat_id" },
          data: {
            receive_id: out.replyCtx.toUserId,
            msg_type: "image",
            content: JSON.stringify({ image_key: imageKey }),
          },
        });
        if (res?.code && res.code !== 0) {
          throw new Error(`飞书发送图片失败 (code=${res.code}): ${res.msg ?? ""}`);
        }
        this.log(`sendAttachment(image:${out.fileName}) to=${out.replyCtx.toUserId} image_key=${imageKey}`);
      } else {
        if (stat.size > FEISHU_MAX_FILE_BYTES) {
          throw new Error("飞书文件大小不能超过 30 MB");
        }
        const fileType = mapFeishuFileType(out.fileName);
        const uploaded = await this.client.im.file.create({
          data: {
            file_type: fileType,
            file_name: out.fileName,
            file: fs.createReadStream(out.filePath),
          },
        });
        const fileKey = uploaded?.file_key;
        if (!fileKey) {
          throw new Error("飞书文件上传未返回 file_key（请确认应用已开通 im:resource 权限）");
        }
        const res = await this.client.im.message.create({
          params: { receive_id_type: "chat_id" },
          data: {
            receive_id: out.replyCtx.toUserId,
            msg_type: "file",
            content: JSON.stringify({ file_key: fileKey }),
          },
        });
        if (res?.code && res.code !== 0) {
          throw new Error(`飞书发送文件失败 (code=${res.code}): ${res.msg ?? ""}`);
        }
        this.log(
          `sendAttachment(file:${out.fileName}, type=${fileType}) to=${out.replyCtx.toUserId} file_key=${fileKey}`,
        );
      }
    } catch (err) {
      throw new Error(formatFeishuError(err));
    }
  }
}

/** 把一段文本包成飞书交互卡片（markdown 元素渲染）。 */
function buildMarkdownCard(text: string): unknown {
  return {
    config: { wide_screen_mode: true },
    elements: [{ tag: "markdown", content: text }],
  };
}

function readStreamWithLimit(stream: Readable, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      stream.destroy();
      reject(err);
    };
    stream.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        fail(new Error(`文件超过 ${Math.floor(maxBytes / (1024 * 1024))} MB 下载限制`));
        return;
      }
      chunks.push(buf);
    });
    stream.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    stream.on("error", (err) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });
  });
}

function formatFeishuError(err: unknown): string {
  const axiosLike = err as {
    message?: string;
    response?: {
      status?: number;
      data?: { code?: number; msg?: string; error?: { message?: string } };
    };
  };
  const apiData = axiosLike?.response?.data;
  if (apiData && (apiData.code !== undefined || apiData.msg)) {
    const codePart = apiData.code !== undefined ? `code=${apiData.code}` : "";
    const msgPart = apiData.msg || apiData.error?.message || "";
    return [codePart, msgPart].filter(Boolean).join(": ");
  }
  if (err instanceof Error) return err.message;
  return String(err);
}
