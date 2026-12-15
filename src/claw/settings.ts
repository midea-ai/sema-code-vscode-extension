/**
 * Claw 自身的轻量偏好，存于 ~/.sema/claw/settings.json。
 *
 * 与 credentials-store 一样是纯 fs 的静态模块：coordinator 可静态引用而不触发
 * 懒载重 chunk，bridge 也可在每次事件处廉价读取，使运行中改设置即时生效。
 */
import fs from "node:fs";
import path from "node:path";

import { clawSettingsPath } from "./paths";

/** 默认空闲超时自动清空上下文时长（分钟）：2 小时；0 表示永不自动清空。 */
export const DEFAULT_CLAW_AUTO_CLEAR_IDLE_MINUTES = 120;

/** 默认远程回答风格提示（每段上下文首次远程输入时注入一次；留空表示不额外约束）。 */
export const DEFAULT_CLAW_REPLY_STYLE = "- 简洁回答";

export const CLAW_REPLY_STYLE_MAX_LENGTH = 500;

interface ClawSettings {
  fileTransferEnabled?: boolean;
  /** 空闲超过指定分钟数后收到新输入先静默清空上下文；0 表示永不自动清空。 */
  autoClearIdleMinutes?: number;
  /** 远程回答风格提示；undefined 使用默认，空字符串表示不注入。 */
  replyStyle?: string;
}

function safeReadJson<T>(p: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8")) as T;
  } catch {
    return null;
  }
}

function updateClawSettings(patch: Partial<ClawSettings>): void {
  const file = clawSettingsPath();
  const cur = safeReadJson<ClawSettings>(file) ?? {};
  const next: ClawSettings = { ...cur, ...patch };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next, null, 2));
}

/** 是否允许收发图片与文件；默认关闭（保持纯文本行为）。 */
export function loadClawFileTransferEnabled(): boolean {
  const s = safeReadJson<ClawSettings>(clawSettingsPath());
  return s?.fileTransferEnabled === true;
}

/** 写入图片与文件收发开关（合并保留 settings.json 中的其它字段）。 */
export function saveClawFileTransferEnabled(enabled: boolean): void {
  updateClawSettings({ fileTransferEnabled: !!enabled });
}

/** 空闲自动清空上下文时长（分钟）；0 表示永不，未配置时默认 120 分钟。 */
export function loadClawAutoClearIdleMinutes(): number {
  const s = safeReadJson<ClawSettings>(clawSettingsPath());
  const v = s?.autoClearIdleMinutes;
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
    return Math.floor(v);
  }
  return DEFAULT_CLAW_AUTO_CLEAR_IDLE_MINUTES;
}

/** 写入空闲自动清空上下文时长（分钟，0 表示永不）。 */
export function saveClawAutoClearIdleMinutes(minutes: number): void {
  const normalized =
    typeof minutes === "number" && Number.isFinite(minutes) && minutes >= 0
      ? Math.floor(minutes)
      : 0;
  updateClawSettings({ autoClearIdleMinutes: normalized });
}

/** 远程回答风格提示；未配置时返回默认值，显式清空时返回空字符串。 */
export function loadClawReplyStyle(): string {
  const s = safeReadJson<ClawSettings>(clawSettingsPath());
  if (typeof s?.replyStyle === "string") {
    return s.replyStyle.slice(0, CLAW_REPLY_STYLE_MAX_LENGTH);
  }
  return DEFAULT_CLAW_REPLY_STYLE;
}

/** 写入远程回答风格提示（允许空字符串表示不追加风格约束）。 */
export function saveClawReplyStyle(style: string): void {
  const normalized = typeof style === "string" ? style.slice(0, CLAW_REPLY_STYLE_MAX_LENGTH) : "";
  updateClawSettings({ replyStyle: normalized });
}
