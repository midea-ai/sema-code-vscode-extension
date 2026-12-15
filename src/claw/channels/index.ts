/** Channel factory. 远程同一时刻只有一个活着，按凭证的 platform 二选一。 */
import { WeChatAdapter } from "./wechat/adapter";
import { FeishuAdapter } from "./feishu/adapter";
import type { ChannelAdapter, ClawCreds } from "./types";

export function createChannel(
  creds: ClawCreds,
  workingDir: string,
  log?: (m: string) => void,
): ChannelAdapter {
  if (creds.platform === "feishu") {
    return new FeishuAdapter(creds, workingDir, log);
  }
  return new WeChatAdapter(creds, workingDir, log);
}

export type {
  AttachmentKind,
  ChannelAdapter,
  ClawCreds,
  FeishuCreds,
  InboundAttachment,
  NormalizedMessage,
  OutboundAttachment,
  OutboundMessage,
  ReplyContext,
  WeChatCreds,
} from "./types";
