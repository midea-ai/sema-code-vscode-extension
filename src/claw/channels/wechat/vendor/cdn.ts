/**
 * Weixin iLink CDN file crypto, upload, and download helpers.
 * Mirrors @tencent-weixin/openclaw-weixin (src/cdn/*) using Node built-in
 * `node:crypto` + global `fetch` (zero third-party deps).
 */
import crypto from "node:crypto";

import { getUploadUrl, isRetryableTransportError } from "./api";
import { logger } from "./shims";
import type { CDNMedia } from "./types";

export const DEFAULT_CDN_BASE_URL = "https://novac2c.cdn.weixin.qq.com/c2c";
const DEFAULT_CDN_TIMEOUT_MS = 120_000;
const MAX_UPLOAD_RETRIES = 3;

export interface UploadedWeixinFile {
  filekey: string;
  downloadEncryptedQueryParam: string;
  /** 32-char lowercase hex string of the 16-byte AES key. */
  aeskeyHex: string;
  /** Base64 encoding of the 32-char hex string (expected by Weixin CDNMedia.aes_key). */
  aesKeyBase64: string;
  fileSize: number;
  fileSizeCiphertext: number;
  rawFileMd5: string;
}

/** AES-128-ECB + PKCS#7 padded ciphertext length (always adds 1..16 bytes). */
export function aesEcbPaddedSize(plaintextSize: number): number {
  return Math.ceil((plaintextSize + 1) / 16) * 16;
}

/** Encrypt plaintext using AES-128-ECB with PKCS#7 padding. */
export function encryptAesEcb(plaintext: Buffer, key: Buffer): Buffer {
  const cipher = crypto.createCipheriv("aes-128-ecb", key, null);
  return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

/** Decrypt AES-128-ECB (PKCS#7 padded) ciphertext. */
export function decryptAesEcb(ciphertext: Buffer, key: Buffer): Buffer {
  const decipher = crypto.createDecipheriv("aes-128-ecb", key, null);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/**
 * Parse Weixin CDNMedia.aes_key (base64):
 *   - 16 decoded bytes: raw 16-byte AES key (common for inbound images)
 *   - 32 decoded ASCII hex bytes: hex-encoded 16-byte AES key (files / outbound)
 */
export function parseAesKey(aesKeyBase64: string): Buffer {
  const decoded = Buffer.from(aesKeyBase64, "base64");
  if (decoded.length === 16) return decoded;
  if (decoded.length === 32) {
    const hex = decoded.toString("ascii");
    if (/^[0-9a-fA-F]{32}$/.test(hex)) {
      return Buffer.from(hex, "hex");
    }
  }
  throw new Error(`invalid aes_key format (decoded ${decoded.length} bytes)`);
}

/** Format Error including Node/undici `err.cause` (e.g. EPIPE / ECONNRESET). */
export function formatErrorDetail(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as Error & { cause?: unknown }).cause;
  if (!cause) return err.message;
  const causeText =
    cause instanceof Error
      ? [(cause as NodeJS.ErrnoException).code, cause.message].filter(Boolean).join(": ")
      : String(cause);
  return causeText ? `${err.message} (${causeText})` : err.message;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

export function buildCdnUploadUrl(params: {
  cdnBaseUrl?: string;
  uploadParam: string;
  filekey: string;
}): string {
  const base = stripTrailingSlash(params.cdnBaseUrl || DEFAULT_CDN_BASE_URL);
  return `${base}/upload?encrypted_query_param=${encodeURIComponent(params.uploadParam)}&filekey=${encodeURIComponent(params.filekey)}`;
}

export function buildCdnDownloadUrl(params: {
  cdnBaseUrl?: string;
  encryptedQueryParam: string;
}): string {
  const base = stripTrailingSlash(params.cdnBaseUrl || DEFAULT_CDN_BASE_URL);
  return `${base}/download?encrypted_query_param=${encodeURIComponent(params.encryptedQueryParam)}`;
}

async function postBufferToCdn(params: {
  url: string;
  ciphertext: Buffer;
  timeoutMs: number;
}): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);
  try {
    const res = await fetch(params.url, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: new Uint8Array(params.ciphertext),
      signal: controller.signal,
    });
    if (res.status >= 400 && res.status < 500) {
      const bodyText = await res.text().catch(() => "");
      const errMsg = res.headers.get("x-error-message") || bodyText;
      throw new Error(`CDN upload client error ${res.status}: ${errMsg}`);
    }
    if (!res.ok) {
      const bodyText = await res.text().catch(() => "");
      const errMsg = res.headers.get("x-error-message") || bodyText;
      throw new Error(`CDN upload server error ${res.status}: ${errMsg}`);
    }
    const encryptedParam = res.headers.get("x-encrypted-param");
    // Always consume response body so undici can cleanly release/recycle the socket.
    await res.arrayBuffer().catch(() => {});
    if (!encryptedParam) {
      throw new Error("CDN upload response missing x-encrypted-param header");
    }
    return encryptedParam;
  } finally {
    clearTimeout(timer);
  }
}

function isNonRetryableUploadError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.message.startsWith("CDN upload client error") ||
    /^getUploadUrl 4\d\d:/.test(err.message)
  );
}

/**
 * Encrypt a plaintext buffer with a fresh random AES-128 key, request a CDN
 * upload target via `ilink/bot/getuploadurl`, upload the ciphertext, and return
 * the metadata required for `sendMessage`.
 *
 * Retries the full `getUploadUrl -> CDN POST` cycle with a fresh `filekey` so
 * both stale keep-alive sockets (`EPIPE` / `ECONNRESET`) and single-use/broken
 * CDN upload tasks recover cleanly.
 */
export async function uploadFileToWeixin(params: {
  baseUrl: string;
  token?: string;
  toUserId: string;
  uploadType: number;
  plaintext: Buffer;
  cdnBaseUrl?: string;
  timeoutMs?: number;
}): Promise<UploadedWeixinFile> {
  const aeskeyBuf = crypto.randomBytes(16);
  const aeskeyHex = aeskeyBuf.toString("hex");
  const rawsize = params.plaintext.length;
  const rawfilemd5 = crypto.createHash("md5").update(params.plaintext).digest("hex");
  const filesize = aesEcbPaddedSize(rawsize);
  const ciphertext = encryptAesEcb(params.plaintext, aeskeyBuf);

  let lastErr: unknown;
  for (let attempt = 1; attempt <= MAX_UPLOAD_RETRIES; attempt++) {
    const filekey = crypto.randomBytes(16).toString("hex");
    try {
      const uploadResp = await getUploadUrl({
        baseUrl: params.baseUrl,
        token: params.token,
        filekey,
        media_type: params.uploadType,
        to_user_id: params.toUserId,
        rawsize,
        rawfilemd5,
        filesize,
        aeskey: aeskeyHex,
        no_need_thumb: true,
      });

      const uploadUrl =
        uploadResp.upload_full_url ||
        (uploadResp.upload_param
          ? buildCdnUploadUrl({
              cdnBaseUrl: params.cdnBaseUrl,
              uploadParam: uploadResp.upload_param,
              filekey,
            })
          : "");
      if (!uploadUrl) {
        throw new Error("getUploadUrl returned neither upload_full_url nor upload_param");
      }

      const downloadEncryptedQueryParam = await postBufferToCdn({
        url: uploadUrl,
        ciphertext,
        timeoutMs: params.timeoutMs ?? DEFAULT_CDN_TIMEOUT_MS,
      });

      return {
        filekey,
        downloadEncryptedQueryParam,
        aeskeyHex,
        aesKeyBase64: Buffer.from(aeskeyHex, "utf-8").toString("base64"),
        fileSize: rawsize,
        fileSizeCiphertext: ciphertext.length,
        rawFileMd5: rawfilemd5,
      };
    } catch (err) {
      lastErr = err;
      if (isNonRetryableUploadError(err)) {
        throw err;
      }
      logger.warn(
        `Weixin CDN upload attempt ${attempt}/${MAX_UPLOAD_RETRIES} failed: ${formatErrorDetail(err)}`,
      );
      if (attempt < MAX_UPLOAD_RETRIES) {
        await new Promise((r) => setTimeout(r, 500 * attempt));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/**
 * Download an inbound file item from Weixin CDN and decrypt it if an AES key
 * is provided. Supports both `image_item.aeskey` (hex) and `cdnRef.aes_key`
 * (base64 raw/hex), trying both on mismatch to handle CDN dedup edge cases.
 */
export async function downloadFileFromWeixin(params: {
  cdnRef?: CDNMedia;
  /** Optional top-level hex AES key (e.g. `image_item.aeskey`). */
  fallbackAesKeyHex?: string;
  cdnBaseUrl?: string;
  maxBytes?: number;
  timeoutMs?: number;
}): Promise<Buffer> {
  const url =
    params.cdnRef?.full_url ||
    (params.cdnRef?.encrypt_query_param
      ? buildCdnDownloadUrl({
          cdnBaseUrl: params.cdnBaseUrl,
          encryptedQueryParam: params.cdnRef.encrypt_query_param,
        })
      : "");
  if (!url) {
    throw new Error("CDN ref has neither full_url nor encrypt_query_param");
  }

  const timeoutMs = params.timeoutMs ?? DEFAULT_CDN_TIMEOUT_MS;
  let rawBuf!: Buffer;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { method: "GET", signal: controller.signal });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`CDN download failed with HTTP ${res.status}`);
      }
      const contentLen = Number(res.headers.get("content-length") || 0);
      if (params.maxBytes && contentLen > params.maxBytes) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`file exceeds max size (${contentLen} > ${params.maxBytes} bytes)`);
      }
      rawBuf = Buffer.from(await res.arrayBuffer());
      break;
    } catch (err) {
      if (!isRetryableTransportError(err) || attempt >= 2) {
        throw err;
      }
      logger.warn(`Weixin CDN download attempt ${attempt}/2 failed, retrying: ${formatErrorDetail(err)}`);
      await new Promise((r) => setTimeout(r, 300 * attempt));
    } finally {
      clearTimeout(timer);
    }
  }

  if (params.maxBytes && rawBuf.length > params.maxBytes) {
    throw new Error(`file exceeds max size (${rawBuf.length} > ${params.maxBytes} bytes)`);
  }

  const candidateKeys: Buffer[] = [];
  const pushKey = (k: Buffer) => {
    if (!candidateKeys.some((existing) => existing.equals(k))) {
      candidateKeys.push(k);
    }
  };
  if (params.fallbackAesKeyHex && /^[0-9a-fA-F]{32}$/.test(params.fallbackAesKeyHex)) {
    pushKey(Buffer.from(params.fallbackAesKeyHex, "hex"));
  }
  if (params.cdnRef?.aes_key) {
    try {
      pushKey(parseAesKey(params.cdnRef.aes_key));
    } catch (e) {
      if (candidateKeys.length === 0) throw e;
    }
  }

  if (candidateKeys.length === 0) {
    return rawBuf;
  }

  let lastErr: unknown;
  for (const key of candidateKeys) {
    try {
      return decryptAesEcb(rawBuf, key);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
