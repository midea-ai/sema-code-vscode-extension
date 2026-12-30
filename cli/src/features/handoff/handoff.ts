/**
 * Session handoff (/handoff) pure domain logic:
 * usage threshold check, command parsing, instruction builder, and result extraction.
 */

export const HANDOFF_COMMAND = 'handoff';
export const HANDOFF_DIR = '.sema/handoffs';
export const HANDOFF_USAGE_PERCENT_THRESHOLD = 50;

export interface HandoffRequest {
  readonly focus: string;
}

export interface HandoffResult {
  readonly prompt: string;
  readonly docPath?: string;
}

export type HandoffPromptLang = 'zh' | 'en';

/**
 * Returns true when context usage reaches >= 50%.
 */
export function shouldSuggestHandoff(
  tokenInfo: { readonly useTokens: number; readonly maxTokens: number } | null | undefined,
): boolean {
  if (!tokenInfo || tokenInfo.maxTokens <= 0) return false;
  const percentage = (tokenInfo.useTokens / tokenInfo.maxTokens) * 100;
  return percentage >= HANDOFF_USAGE_PERCENT_THRESHOLD;
}

/**
 * Parses `/handoff [focus]` input. Returns `null` if not a handoff command.
 */
export function parseHandoffCommand(text: string): HandoffRequest | null {
  const m = text.trim().match(/^\/handoff(?:\s+([\s\S]*))?$/i);
  if (!m) return null;
  return { focus: (m[1] ?? '').trim() };
}

/**
 * Formats timestamp prefix `YYYYMMDD-HHmmss` for handoff document filenames.
 */
export function formatHandoffTimestamp(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

/**
 * Builds the instruction sent to the model for `/handoff`.
 */
export function buildHandoffInstruction(
  focus: string,
  lang: HandoffPromptLang = 'zh',
  now: Date = new Date(),
): string {
  const docPath = `${HANDOFF_DIR}/${formatHandoffTimestamp(now)}-<slug>.md`;

  if (lang === 'zh') {
    const focusLine = focus ? `这次交接重点关注：${focus}\n` : '';
    return `当前会话上下文太长了，我要开启新会话继续。请把后续工作需要的关键信息整理成交接文档，写入 \`${docPath}\`（slug 用简短的小写英文 kebab-case），文档使用当前对话的语言。
${focusLine}只写交接文档，不要改动其他代码。
最后用如下格式给我一段可以直接发到新会话的开场提示词：
\`\`\`handoff
@${docPath} <开场提示词>
\`\`\``;
  }

  const focusLine = focus ? `Focus for this handoff: ${focus}\n` : '';
  return `This session's context is getting long, so I'm starting a new one. Please capture the key information needed to continue the work into a handoff document at \`${docPath}\` (slug: short lowercase English kebab-case), written in the language of this conversation.
${focusLine}Only write the handoff document; don't modify other code.
Finally, give me an opening prompt for the new session in this format:
\`\`\`handoff
@${docPath} <opening prompt>
\`\`\``;
}

const HANDOFF_DOC_PATH_RE = /\.sema\/handoffs\/[^\s"'`<>()[\]]+?\.md/g;

/**
 * Normalizes a file path to relative `.sema/handoffs/<name>.md` if it matches.
 */
export function normalizeHandoffDocPath(rawPath: string): string | undefined {
  const normalized = rawPath.replace(/\\/g, '/');
  const m = normalized.match(/\.sema\/handoffs\/[^\s"'`<>()[\]]+?\.md/);
  return m ? m[0] : undefined;
}

/**
 * Extracts a `.sema/handoffs/*.md` path written by a `write_file` tool completion event.
 */
export function extractWrittenHandoffDocPath(
  toolName: string,
  title: string | undefined,
  content: string | Record<string, unknown> | undefined,
): string | undefined {
  const lowerTool = toolName.toLowerCase();
  if (lowerTool !== 'write_file' && lowerTool !== 'writefile') {
    return undefined;
  }

  const candidates: string[] = [];
  if (typeof title === 'string') candidates.push(title);
  if (typeof content === 'string') {
    candidates.push(content);
  } else if (content && typeof content === 'object') {
    for (const key of ['filePath', 'file_path', 'path', 'targetPath', 'title']) {
      const val = content[key];
      if (typeof val === 'string') candidates.push(val);
    }
    const args = content['args'];
    if (args && typeof args === 'object') {
      const argsObj = args as Record<string, unknown>;
      for (const key of ['filePath', 'file_path', 'path']) {
        const val = argsObj[key];
        if (typeof val === 'string') candidates.push(val);
      }
    }
  }

  for (const c of candidates) {
    const found = normalizeHandoffDocPath(c);
    if (found) return found;
  }
  return undefined;
}

/**
 * Extracts the opening prompt (and optional docPath) from the assistant's reply
 * in a `/handoff` turn, with fallback to a written handoff document path.
 */
export function extractHandoffResult(
  assistantText: string,
  fallbackInstruction: string,
  writtenDocPath?: string,
): HandoffResult | null {
  const text = assistantText || '';

  // 1. Prefer the last fenced ```handoff / ~~~handoff block
  const handoffBlocks = [
    ...text.matchAll(/(`{3,}|~{3,})handoff[^\n`]*\r?\n([\s\S]*?)\1/gi),
  ];
  for (let i = handoffBlocks.length - 1; i >= 0; i -= 1) {
    const raw = (handoffBlocks[i]?.[2] ?? '').trim();
    if (raw) {
      const inlinePath = normalizeHandoffDocPath(raw);
      const prompt =
        !inlinePath && writtenDocPath ? `@${writtenDocPath} ${raw}` : raw;
      return { prompt, docPath: inlinePath ?? writtenDocPath };
    }
  }

  // 2. Next, any fenced block referencing @.sema/handoffs/...md
  const anyBlocks = [...text.matchAll(/```[^\n`]*\r?\n([\s\S]*?)```/g)];
  for (let i = anyBlocks.length - 1; i >= 0; i -= 1) {
    const prompt = (anyBlocks[i]?.[1] ?? '').trim();
    if (
      prompt &&
      /@"?\.sema\/handoffs\/[^\s"'`<>()[\]]+?\.md"?/.test(prompt)
    ) {
      const docPath = normalizeHandoffDocPath(prompt) ?? writtenDocPath;
      return { prompt, docPath };
    }
  }

  // 3. Fallback: compose a continuation prompt if we know the handoff doc path
  const textMatches = text.match(HANDOFF_DOC_PATH_RE);
  const docPath =
    writtenDocPath ??
    (textMatches ? textMatches[textMatches.length - 1] : undefined);
  if (docPath) {
    return {
      prompt: `@${docPath} ${fallbackInstruction}`,
      docPath,
    };
  }

  return null;
}
