/**
 * In-process Loopback Streamable HTTP MCP server (`claw-file`).
 *
 * Exposes a single tool `send_file` so the agent can send local images or
 * documents (PDF / Excel / Word / CSV / PNG / ...) directly through the active
 * Claw channel without spawning an external child process or persisting
 * volatile WeChat `context_token`s to disk.
 *
 * Lifecycle is strictly coupled to Claw running + `fileTransferEnabled`:
 *   start() -> bind 127.0.0.1:0 with random Bearer token -> addMCPServer
 *   stop()  -> removeMCPServer -> close HTTP server
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import type { MCPServerConfig } from "sema-core/types";
import { SemaProcessWrapper } from "../core/semaProcessWrapper";
import type { AttachmentKind } from "./channels/types";

export const CLAW_FILE_MCP_NAME = "claw-file";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
const DEFAULT_MAX_FILE_BYTES = 50 * 1024 * 1024; // 50 MB (WeChat); Feishu passes 30 MB
const MAX_RPC_BODY_BYTES = 1024 * 1024; // 1 MB

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);

export interface SendFileToolRequest {
  filePath: string;
  kind: AttachmentKind;
  fileName: string;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function buildSendFileTool(maxFileBytes: number) {
  const maxFileLabel = formatBytes(maxFileBytes);
  return {
    name: "send_file",
    description:
      "Send a local image or file (e.g. PNG/JPG/PDF/XLSX/DOCX/CSV/MD) to the connected remote chat (WeChat / Feishu). " +
      "Sends ONLY the image or file itself with no accompanying text (put any explanation in your regular text reply). " +
      "Only call when replying to a remote chat user or when the user explicitly asks to send a file/image to remote chat. " +
      "File restrictions: " +
      "(1) Allowed locations: must be inside the current workspace, the system temp directory (os.tmpdir(), /tmp, or /var/tmp), or ~/.sema/attachments; " +
      `(2) Size limit: must be non-empty (> 0 B); images max 10 MB, documents/files max ${maxFileLabel}; ` +
      "(3) Image formats: PNG, JPG, JPEG, GIF, WebP, BMP (other formats must use type='file' or be converted first).",
    inputSchema: {
      type: "object",
      properties: {
        filePath: {
          type: "string",
          description:
            "Absolute path to the local image or file to send. Must be inside the current workspace, system temp directory (os.tmpdir() / /tmp / /var/tmp), or ~/.sema/attachments.",
        },
        type: {
          type: "string",
          enum: ["auto", "image", "file"],
          description:
            `Delivery mode: 'auto' (default) sends PNG/JPG/JPEG/GIF/WebP/BMP as image (max 10 MB) and other files as document (max ${maxFileLabel}); set 'file' to send an image uncompressed as a document (max ${maxFileLabel}).`,
        },
      },
      required: ["filePath"],
    },
  };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function safeRealpath(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

function isWithinDir(target: string, root: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export class ClawFileMcp {
  private server?: http.Server;
  private authToken?: string;
  private registered = false;
  /** Serialize start/stop transitions so rapid switch toggles never race. */
  private chain: Promise<unknown> = Promise.resolve();
  private readonly sendFileTool: ReturnType<typeof buildSendFileTool>;

  constructor(
    private readonly processWrapper: SemaProcessWrapper,
    private readonly workingDir: string,
    private readonly onSendFile: (req: SendFileToolRequest) => Promise<void>,
    private readonly log: (m: string) => void = () => {},
    private readonly maxFileBytes: number = DEFAULT_MAX_FILE_BYTES,
  ) {
    this.sendFileTool = buildSendFileTool(maxFileBytes);
  }

  start(): Promise<void> {
    const task = this.chain.then(() => this.doStart(), () => this.doStart());
    this.chain = task.catch(() => undefined);
    return task;
  }

  stop(): Promise<void> {
    const task = this.chain.then(() => this.doStop(), () => this.doStop());
    this.chain = task.catch(() => undefined);
    return task;
  }

  private async doStart(): Promise<void> {
    if (this.server) return;

    const token = crypto.randomBytes(24).toString("hex");
    const server = http.createServer((req, res) => {
      void this.handleHttp(req, res, token);
    });

    const port = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        const addr = server.address();
        if (!addr || typeof addr === "string") {
          reject(new Error("failed to bind loopback MCP server"));
          return;
        }
        resolve(addr.port);
      });
    });

    this.server = server;
    this.authToken = token;

    const config: MCPServerConfig = {
      name: CLAW_FILE_MCP_NAME,
      transport: "http",
      url: `http://127.0.0.1:${port}/mcp`,
      headers: { Authorization: `Bearer ${token}` },
      description: "Claw 远程图片与文件发送服务",
      scope: "user",
    };

    try {
      await this.processWrapper.addMCPServer(config);
      this.registered = true;
      this.log(`claw-file MCP started on 127.0.0.1:${port}`);
    } catch (err) {
      await this.closeServer();
      throw err;
    }
  }

  private async doStop(): Promise<void> {
    if (this.registered) {
      try {
        const servers = await this.processWrapper.getMCPServerInfo();
        const found = servers.find(
          (s) => s.config.name === CLAW_FILE_MCP_NAME && (s.scope ?? s.config.scope) === "user",
        );
        if (found) {
          await this.processWrapper.removeMCPServer(CLAW_FILE_MCP_NAME);
        }
      } catch (err) {
        this.log(`removeMCPServer(${CLAW_FILE_MCP_NAME}) failed: ${String(err)}`);
      }
      this.registered = false;
    }
    await this.closeServer();
    this.log("claw-file MCP stopped");
  }

  private async closeServer(): Promise<void> {
    const srv = this.server;
    this.server = undefined;
    this.authToken = undefined;
    if (!srv) return;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
      // Proactively drop keep-alive connections so shutdown/disable never stalls waiting for socket idle timeout.
      if (typeof (srv as http.Server & { closeAllConnections?: () => void }).closeAllConnections === "function") {
        (srv as http.Server & { closeAllConnections: () => void }).closeAllConnections();
      }
    });
  }

  // --- minimal Streamable HTTP MCP JSON-RPC 2.0 handler ---------------------

  private async handleHttp(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    expectedToken: string,
  ): Promise<void> {
    if (!isAuthorized(req.headers.authorization, expectedToken)) {
      res.writeHead(401, { "Content-Type": "application/json", Connection: "close" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }

    if (req.method === "GET") {
      // Stateless server: no SSE notification stream needed.
      res.writeHead(405, { Allow: "POST, DELETE", Connection: "close" });
      res.end();
      return;
    }

    if (req.method === "DELETE") {
      res.writeHead(200, { Connection: "close" });
      res.end();
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST, DELETE", Connection: "close" });
      res.end();
      return;
    }

    let rawBody: string;
    try {
      rawBody = await readBody(req, MAX_RPC_BODY_BYTES);
    } catch (err) {
      res.writeHead(413, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(err) }));
      return;
    }

    let payload: JsonRpcRequest | JsonRpcRequest[];
    try {
      payload = JSON.parse(rawBody) as JsonRpcRequest | JsonRpcRequest[];
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        }),
      );
      return;
    }

    const messages = Array.isArray(payload) ? payload : [payload];
    const responses: Record<string, unknown>[] = [];

    for (const msg of messages) {
      const isNotification = msg.id === undefined;
      if (isNotification) continue;
      const resp = await this.dispatchRpc(msg);
      responses.push(resp);
    }

    if (responses.length === 0) {
      // Pure notification(s) -> 202 Accepted per MCP Streamable HTTP spec.
      res.writeHead(202);
      res.end();
      return;
    }

    const out = Array.isArray(payload) ? responses : responses[0];
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(out));
  }

  private async dispatchRpc(req: JsonRpcRequest): Promise<Record<string, unknown>> {
    const id = req.id ?? null;
    try {
      switch (req.method) {
        case "initialize": {
          const clientVersion =
            typeof req.params?.protocolVersion === "string"
              ? req.params.protocolVersion
              : "2025-03-26";
          return {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: clientVersion,
              capabilities: { tools: {} },
              serverInfo: { name: CLAW_FILE_MCP_NAME, version: "1.0.0" },
            },
          };
        }
        case "ping":
          return { jsonrpc: "2.0", id, result: {} };
        case "tools/list":
          return { jsonrpc: "2.0", id, result: { tools: [this.sendFileTool] } };
        case "tools/call": {
          const toolName = req.params?.name;
          const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
          if (toolName !== this.sendFileTool.name) {
            return {
              jsonrpc: "2.0",
              id,
              result: {
                isError: true,
                content: [{ type: "text", text: `未知工具：${String(toolName)}` }],
              },
            };
          }
          const result = await this.executeSendFile(args);
          return { jsonrpc: "2.0", id, result };
        }
        default:
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Method not found: ${String(req.method)}` },
          };
      }
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  private async executeSendFile(
    args: Record<string, unknown>,
  ): Promise<{ isError?: boolean; content: Array<{ type: "text"; text: string }> }> {
    const rawPath = typeof args.filePath === "string" ? args.filePath.trim() : "";
    if (!rawPath) {
      return toolError("缺少参数 filePath（本地文件绝对路径）。");
    }

    const mode = typeof args.type === "string" ? args.type : "auto";
    if (mode !== "auto" && mode !== "image" && mode !== "file") {
      return toolError(`不支持的 type 参数：${mode}，可选值为 auto / image / file。`);
    }

    const resolvedPath = path.isAbsolute(rawPath)
      ? path.resolve(rawPath)
      : path.resolve(this.workingDir, rawPath);

    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolvedPath);
    } catch {
      return toolError(`文件不存在：${resolvedPath}`);
    }
    if (!stat.isFile()) {
      return toolError(`路径不是普通文件：${resolvedPath}`);
    }

    const realPath = safeRealpath(resolvedPath);
    if (!realPath) {
      return toolError(`无法解析文件路径：${resolvedPath}`);
    }

    if (!this.isAllowedPath(realPath)) {
      return toolError(
        `出于安全限制，仅允许发送当前工作区、系统临时目录或 ~/.sema/attachments 目录内的文件：${resolvedPath}`,
      );
    }

    if (stat.size === 0) {
      return toolError(`文件为空（0 字节），无法发送：${path.basename(resolvedPath)}`);
    }

    const ext = path.extname(resolvedPath).toLowerCase();
    const isNativeImage = IMAGE_EXTENSIONS.has(ext);
    if (mode === "image" && !isNativeImage) {
      return toolError(
        `格式 ${ext || "(无后缀)"} 不支持作为图片气泡发送（仅支持 PNG/JPG/JPEG/GIF/WebP/BMP）。可改用 type="file" 作为文件发送，或先转换为 PNG。`,
      );
    }

    const kind: AttachmentKind =
      mode === "image" ? "image" : mode === "file" ? "file" : isNativeImage ? "image" : "file";

    if (kind === "image" && stat.size > MAX_IMAGE_BYTES) {
      return toolError(
        `图片大小 ${formatBytes(stat.size)} 超过 10 MB 限制。可先压缩后再发，或指定 type="file" 作为原文件发送。`,
      );
    }
    if (kind === "file" && stat.size > this.maxFileBytes) {
      return toolError(`文件大小 ${formatBytes(stat.size)} 超过 ${formatBytes(this.maxFileBytes)} 限制。`);
    }

    const fileName = path.basename(resolvedPath);
    try {
      await this.onSendFile({ filePath: realPath, kind, fileName });
      const label = kind === "image" ? "图片" : "文件";
      return {
        content: [{ type: "text", text: `已发送${label}到远程聊天：${fileName}（${formatBytes(stat.size)}）` }],
      };
    } catch (err) {
      const detail = formatErrorDetail(err);
      this.log(`claw-file send_file failed (${fileName}): ${detail}`);
      return toolError(`发送失败：${detail}`);
    }
  }

  private isAllowedPath(realTarget: string): boolean {
    const candidates: string[] = [
      this.workingDir,
      os.tmpdir(),
      // Only expose ~/.sema/attachments (generated images / pasted attachments),
      // never the ~/.sema root which holds credentials, models.json, .mcp.json, etc.
      path.join(SemaProcessWrapper.getSemaRootDir(), "attachments"),
    ];
    if (process.platform !== "win32") {
      // On macOS, os.tmpdir() points to /var/folders/.../T rather than /tmp (/private/tmp),
      // yet shell commands and tools commonly write temp files to /tmp or /var/tmp.
      candidates.push("/tmp", "/var/tmp");
    }
    const allowedRoots = Array.from(
      new Set(candidates.map((p) => safeRealpath(p)).filter((r): r is string => Boolean(r))),
    );
    return allowedRoots.some((root) => isWithinDir(realTarget, root));
  }
}

function isAuthorized(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader) return false;
  const expected = `Bearer ${expectedToken}`;
  const a = Buffer.from(authHeader, "utf-8");
  const b = Buffer.from(expected, "utf-8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function formatErrorDetail(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as Error & { cause?: unknown }).cause;
  if (!cause) return err.message;
  const causeText =
    cause instanceof Error
      ? [(cause as NodeJS.ErrnoException).code, cause.message].filter(Boolean).join(": ")
      : String(cause);
  return causeText ? `${err.message} (${causeText})` : err.message;
}

function toolError(text: string): { isError: true; content: Array<{ type: "text"; text: string }> } {
  return { isError: true, content: [{ type: "text", text }] };
}

function readBody(req: http.IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error("request body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}
