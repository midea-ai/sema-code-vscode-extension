import type { CliCronTask } from './types.js';

export function sortCronTasks(
  tasks: readonly CliCronTask[],
): readonly CliCronTask[] {
  return [...tasks].sort((a, b) => {
    if (a.status !== b.status) return a.status ? -1 : 1;
    const aNext = a.nextFireAt[0] ?? Number.POSITIVE_INFINITY;
    const bNext = b.nextFireAt[0] ?? Number.POSITIVE_INFINITY;
    if (aNext !== bNext) return aNext - bNext;
    return a.createdAt - b.createdAt;
  });
}

export function formatCronTimestamp(ts: number, now: Date = new Date()): string {
  if (!Number.isFinite(ts) || ts <= 0) return '-';
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (y === now.getFullYear()) {
    return `${m}-${day} ${hh}:${mm}`;
  }
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function summarizeCronPrompt(task: string, maxChars = 100): string {
  const singleLine = task.replace(/\s+/g, ' ').trim();
  const chars = Array.from(singleLine);
  if (chars.length <= maxChars) return singleLine;
  return `${chars.slice(0, maxChars).join('')}…`;
}
