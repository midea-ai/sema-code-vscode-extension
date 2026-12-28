import { dirname, isAbsolute, join } from 'node:path';
import type {
  CliMemoryIndexEntry,
  CliMemoryInfo,
  CliRuleInfo,
} from './types.js';

export function isExternalReadonly(from?: string): boolean {
  return Boolean(from && from !== 'sema');
}

export function getRuleGroup(item: CliRuleInfo): 'project' | 'user' | 'other' {
  if (isExternalReadonly(item.from)) return 'other';
  return item.locate === 'user' ? 'user' : 'project';
}

export function getMemoryGroup(item: CliMemoryInfo): 'project' | 'other' {
  return isExternalReadonly(item.from) ? 'other' : 'project';
}

export function parseMemoryIndex(
  prompt: string,
  memoryFilePath?: string,
): CliMemoryIndexEntry[] {
  const baseDir = memoryFilePath ? dirname(memoryFilePath) : '.sema/memory';
  const out: CliMemoryIndexEntry[] = [];
  for (const line of prompt.split(/\r?\n/)) {
    const m = line.match(
      /^\s*[-*]\s*\[([^\]]+)\]\(([^)]+)\)\s*(?:[—–-]+\s*)?(.*)$/,
    );
    if (!m) continue;
    const title = m[1]!.trim();
    const file = m[2]!.trim();
    const hook = m[3]!.trim();
    const resolvedPath = isAbsolute(file)
      ? file
      : join(baseDir, file.replace(/^\.\//, ''));
    out.push({ title, file, hook, resolvedPath });
  }
  return out;
}

export function getMemoryEntryCount(item: CliMemoryInfo): number {
  const parsed = parseMemoryIndex(item.prompt || '', item.filePath);
  if (parsed.length > 0) return parsed.length;
  return item.prompt.trim() ? 1 : 0;
}
