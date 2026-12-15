/**
 * Shared local persistence helpers for inbound remote attachments (WeChat & Feishu).
 * Files are written to `<workingDir>/.sema/claw/` preserving their original names
 * (appending `-2`, `-3` only on collision).
 */
import fs from "node:fs";
import path from "node:path";

import { projectClawDir } from "../paths";
import type { AttachmentKind, InboundAttachment } from "./types";

export const MAX_INBOUND_FILE_BYTES = 100 * 1024 * 1024; // 100 MB

export function detectImageType(buf: Buffer): { ext: string; mimeType: string } {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { ext: ".png", mimeType: "image/png" };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: ".jpg", mimeType: "image/jpeg" };
  }
  if (buf.length >= 6 && buf.subarray(0, 4).toString("ascii") === "GIF8") {
    return { ext: ".gif", mimeType: "image/gif" };
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { ext: ".webp", mimeType: "image/webp" };
  }
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) {
    return { ext: ".bmp", mimeType: "image/bmp" };
  }
  return { ext: ".jpg", mimeType: "image/jpeg" };
}

export function formatTimestamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

/** Strip path separators and invalid filename characters while keeping original name intact. */
export function sanitizeFileName(raw: string): string {
  const base = path.basename(raw.trim()).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  if (!base || base === "." || base === "..") {
    return `file-${formatTimestamp(new Date())}`;
  }
  return base;
}

/** Allocate a non-colliding file path in `dir`: preserve `fileName`, only append `-2`, `-3` on collision. */
export function allocateUniquePath(dir: string, fileName: string): { filePath: string; fileName: string } {
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  let candidateName = fileName;
  let candidatePath = path.join(dir, candidateName);
  let seq = 2;
  while (fs.existsSync(candidatePath)) {
    candidateName = `${stem}-${seq}${ext}`;
    candidatePath = path.join(dir, candidateName);
    seq += 1;
  }
  return { filePath: candidatePath, fileName: candidateName };
}

/** Save a downloaded image/file buffer into `<workingDir>/.sema/claw/`. */
export function saveInboundAttachment(params: {
  workingDir: string;
  kind: AttachmentKind;
  buffer: Buffer;
  fileName?: string;
}): InboundAttachment {
  const { workingDir, kind, buffer } = params;
  if (buffer.length === 0) {
    throw new Error("文件内容为空");
  }

  const dir = projectClawDir(workingDir);
  let rawFileName: string;
  let mimeType: string | undefined;
  if (kind === "image") {
    const detected = detectImageType(buffer);
    mimeType = detected.mimeType;
    rawFileName = params.fileName
      ? sanitizeFileName(params.fileName)
      : `image-${formatTimestamp(new Date())}${detected.ext}`;
  } else {
    rawFileName = sanitizeFileName(params.fileName || `file-${formatTimestamp(new Date())}`);
  }

  const { filePath, fileName } = allocateUniquePath(dir, rawFileName);
  fs.writeFileSync(filePath, buffer);

  return {
    kind,
    filePath,
    fileName,
    mimeType,
    size: buffer.length,
  };
}
