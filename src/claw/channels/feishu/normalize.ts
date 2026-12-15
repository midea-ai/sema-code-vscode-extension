/**
 * 飞书 im.message.receive_v1 事件 -> 文本 + 原始附件引用（对齐微信 normalize）。
 *
 * claw 定位是「本人的远程」：只处理与机器人的单人私聊（p2p），群聊一律忽略——
 * 更安全、也和微信单聊语义一致。回复用 chat_id，放进 replyCtx.toUserId；adapter
 * 发送时固定 receive_id_type='chat_id'。
 *
 * 附件的实际下载在 FeishuAdapter 中按 fileTransferEnabled 开关决定，保持本模块纯同步。
 */
import type { AttachmentKind, NormalizedMessage, ReplyContext } from "../types";

/** 飞书事件 data 的最小结构。 */
export interface FeishuReceiveData {
  sender?: { sender_id?: { open_id?: string } };
  message?: {
    message_id?: string;
    chat_id?: string;
    chat_type?: string; // 'p2p' | 'group'
    message_type?: string; // 'text' | 'image' | 'file' | 'post' | 'media' | 'audio' | ...
    content?: string; // JSON 串
  };
}

export interface FeishuAttachmentRef {
  kind: AttachmentKind;
  /** 传给 im.messageResource.get 的 query.type（'image' | 'file'）。 */
  resourceType: "image" | "file";
  messageId: string;
  fileKey: string;
  fileName?: string;
}

export interface ExtractedFeishuMessage {
  text: string;
  fromUserId: string;
  replyCtx: ReplyContext;
  attachmentRefs: FeishuAttachmentRef[];
}

interface PostElement {
  tag?: string;
  text?: string;
  href?: string;
  image_key?: string;
  file_key?: string;
  file_name?: string;
}

interface PostBody {
  title?: string;
  content?: PostElement[][];
}

function safeParseJson(raw?: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * 飞书富文本（post）消息在不同版本事件中可能是：
 * - 直接形态：{ title, content: [[...]] }
 * - 多语言包裹形态：{ zh_cn: { title, content: [[...]] } }
 */
function unwrapPostBody(obj: Record<string, unknown>): PostBody | null {
  if (Array.isArray(obj.content)) {
    return obj as unknown as PostBody;
  }
  for (const locale of ["zh_cn", "en_us", "ja_jp"]) {
    const v = obj[locale];
    if (v && typeof v === "object" && Array.isArray((v as PostBody).content)) {
      return v as PostBody;
    }
  }
  for (const v of Object.values(obj)) {
    if (v && typeof v === "object" && Array.isArray((v as PostBody).content)) {
      return v as PostBody;
    }
  }
  return null;
}

function extractPost(
  obj: Record<string, unknown>,
  messageId: string,
): { text: string; refs: FeishuAttachmentRef[] } {
  const body = unwrapPostBody(obj);
  if (!body) return { text: "", refs: [] };

  const lines: string[] = [];
  const refs: FeishuAttachmentRef[] = [];

  if (typeof body.title === "string" && body.title.trim()) {
    lines.push(body.title.trim());
  }

  for (const para of body.content ?? []) {
    if (!Array.isArray(para)) continue;
    const parts: string[] = [];
    for (const el of para) {
      if (!el || typeof el !== "object") continue;
      if (el.tag === "text" && typeof el.text === "string") {
        parts.push(el.text);
      } else if (el.tag === "a") {
        const label = typeof el.text === "string" ? el.text.trim() : "";
        const href = typeof el.href === "string" ? el.href.trim() : "";
        if (label && href && label !== href) parts.push(`${label} (${href})`);
        else if (label || href) parts.push(label || href);
      } else if (el.tag === "code_block" && typeof el.text === "string") {
        parts.push(el.text);
      } else if (el.tag === "md" && typeof el.text === "string") {
        parts.push(el.text);
      } else if (el.tag === "img" && typeof el.image_key === "string" && el.image_key && messageId) {
        refs.push({
          kind: "image",
          resourceType: "image",
          messageId,
          fileKey: el.image_key,
        });
      } else if (el.tag === "media" && typeof el.file_key === "string" && el.file_key && messageId) {
        refs.push({
          kind: "file",
          resourceType: "file",
          messageId,
          fileKey: el.file_key,
          fileName: typeof el.file_name === "string" ? el.file_name : undefined,
        });
      }
    }
    const line = parts.join("").trim();
    if (line) lines.push(line);
  }

  return { text: lines.join("\n").trim(), refs };
}

/** 解析飞书私聊消息，提取文本与待下载的图片/文件引用；非 p2p 或空内容返回 null。 */
export function extractFeishuMessage(data: FeishuReceiveData): ExtractedFeishuMessage | null {
  const msg = data.message;
  if (!msg?.chat_id) return null;
  // 只收单人私聊；群聊（含被 @）一律不响应。
  if (msg.chat_type !== "p2p") return null;

  const messageId = msg.message_id ?? "";
  const msgType = msg.message_type || "text";
  const contentObj = safeParseJson(msg.content);

  let text = "";
  const attachmentRefs: FeishuAttachmentRef[] = [];

  switch (msgType) {
    case "text": {
      if (typeof contentObj.text === "string") {
        text = contentObj.text.trim();
      }
      break;
    }
    case "image": {
      const imageKey = typeof contentObj.image_key === "string" ? contentObj.image_key.trim() : "";
      if (imageKey && messageId) {
        attachmentRefs.push({
          kind: "image",
          resourceType: "image",
          messageId,
          fileKey: imageKey,
        });
      }
      break;
    }
    case "file": {
      const fileKey = typeof contentObj.file_key === "string" ? contentObj.file_key.trim() : "";
      const fileName = typeof contentObj.file_name === "string" ? contentObj.file_name.trim() : undefined;
      if (fileKey && messageId) {
        attachmentRefs.push({
          kind: "file",
          resourceType: "file",
          messageId,
          fileKey,
          fileName: fileName || undefined,
        });
      }
      break;
    }
    case "media": {
      const fileKey = typeof contentObj.file_key === "string" ? contentObj.file_key.trim() : "";
      const fileName = typeof contentObj.file_name === "string" ? contentObj.file_name.trim() : undefined;
      if (fileKey && messageId) {
        attachmentRefs.push({
          kind: "file",
          resourceType: "file",
          messageId,
          fileKey,
          fileName: fileName || undefined,
        });
      }
      break;
    }
    case "audio": {
      const fileKey = typeof contentObj.file_key === "string" ? contentObj.file_key.trim() : "";
      if (fileKey && messageId) {
        attachmentRefs.push({
          kind: "file",
          resourceType: "file",
          messageId,
          fileKey,
          fileName: "audio.opus",
        });
      }
      break;
    }
    case "post": {
      const extracted = extractPost(contentObj, messageId);
      text = extracted.text;
      attachmentRefs.push(...extracted.refs);
      break;
    }
    default:
      return null;
  }

  if (!text && attachmentRefs.length === 0) return null;

  const fromUserId = data.sender?.sender_id?.open_id ?? msg.chat_id;
  return {
    text,
    fromUserId,
    replyCtx: { toUserId: msg.chat_id },
    attachmentRefs,
  };
}

/** 纯文本归一（保留作兼容入口）。 */
export function normalizeFeishu(data: FeishuReceiveData): NormalizedMessage | null {
  const extracted = extractFeishuMessage(data);
  if (!extracted || !extracted.text) return null;
  return {
    text: extracted.text,
    fromUserId: extracted.fromUserId,
    replyCtx: extracted.replyCtx,
  };
}
