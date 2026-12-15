/**
 * WeixinMessage -> text + raw attachment references (image / file).
 * Actual CDN downloading happens in WeChatAdapter when fileTransferEnabled is on,
 * keeping normalize pure and synchronous.
 */
import { MessageItemType } from "./vendor/types";
import type { CDNMedia, WeixinMessage } from "./vendor/types";
import type { AttachmentKind, NormalizedMessage, ReplyContext } from "../types";

export interface WeixinAttachmentRef {
  kind: AttachmentKind;
  cdnRef?: CDNMedia;
  /** Top-level hex AES key on ImageItem (preferred when present). */
  fallbackAesKeyHex?: string;
  /** Original filename from FileItem (undefined for images). */
  fileName?: string;
}

export interface ExtractedWeixinMessage {
  text: string;
  fromUserId: string;
  replyCtx: ReplyContext;
  attachmentRefs: WeixinAttachmentRef[];
}

/** Extract plain text from a message's item list (text + voice-to-text). */
function bodyFromItemList(msg: WeixinMessage): string {
  const parts: string[] = [];
  for (const item of msg.item_list ?? []) {
    if (item.type === MessageItemType.TEXT && item.text_item?.text) {
      parts.push(item.text_item.text);
    } else if (item.type === MessageItemType.VOICE && item.voice_item?.text) {
      // Server-provided speech-to-text, when present.
      parts.push(item.voice_item.text);
    }
  }
  return parts.join("\n").trim();
}

/** Extract downloadable IMAGE / FILE references from item_list. */
function attachmentsFromItemList(msg: WeixinMessage): WeixinAttachmentRef[] {
  const refs: WeixinAttachmentRef[] = [];
  for (const item of msg.item_list ?? []) {
    if (item.type === MessageItemType.IMAGE && item.image_item) {
      const img = item.image_item;
      if (img.media?.encrypt_query_param || img.media?.full_url) {
        refs.push({
          kind: "image",
          cdnRef: img.media,
          fallbackAesKeyHex: img.aeskey,
        });
      }
    } else if (item.type === MessageItemType.FILE && item.file_item) {
      const f = item.file_item;
      if (f.media?.encrypt_query_param || f.media?.full_url) {
        refs.push({
          kind: "file",
          cdnRef: f.media,
          fileName: f.file_name,
        });
      }
    }
  }
  return refs;
}

/** Extract sender, text, replyCtx, and attachment refs; returns null when sender is missing. */
export function extractWeixinMessage(msg: WeixinMessage): ExtractedWeixinMessage | null {
  const fromUserId = msg.from_user_id ?? "";
  if (!fromUserId) return null;
  const text = bodyFromItemList(msg);
  const attachmentRefs = attachmentsFromItemList(msg);
  if (!text && attachmentRefs.length === 0) return null;
  return {
    text,
    fromUserId,
    replyCtx: { toUserId: fromUserId, contextToken: msg.context_token },
    attachmentRefs,
  };
}

/** Text-only normalization (kept for text-only fallback when fileTransferEnabled is off). */
export function normalize(msg: WeixinMessage): NormalizedMessage | null {
  const extracted = extractWeixinMessage(msg);
  if (!extracted || !extracted.text) return null;
  return {
    text: extracted.text,
    fromUserId: extracted.fromUserId,
    replyCtx: extracted.replyCtx,
  };
}
