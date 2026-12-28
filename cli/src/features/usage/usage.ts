import type {
  CliUsageDayRow,
  CliUsageModelRow,
  CliUsageRangeSummary,
  CliUsageSkillRow,
  CliUsageStatsData,
  CliUsageTokens,
  CliUsageToolRow,
  UsageRange,
} from './types.js';

export const USAGE_RANGES: readonly UsageRange[] = ['7d', '30d', '1y'];

export const USAGE_RANGE_DAYS: Readonly<Record<UsageRange, number>> = {
  '7d': 7,
  '30d': 30,
  '1y': 365,
};

function trimZero(s: string): string {
  return s.endsWith('.0') ? s.slice(0, -2) : s;
}

export function tokenTotal(tokens: CliUsageTokens): number {
  return tokens.hit + tokens.miss + tokens.output;
}

export function formatUsageTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${Math.round(n / 1000)} K`;
  if (n < 1_000_000_000) return `${trimZero((n / 1_000_000).toFixed(1))} M`;
  return `${trimZero((n / 1_000_000_000).toFixed(1))} B`;
}

export function formatUsageCount(n: number): string {
  if (n < 10_000) return n.toLocaleString('en-US');
  if (n < 1_000_000) return `${trimZero((n / 1000).toFixed(1))} K`;
  return `${trimZero((n / 1_000_000).toFixed(1))} M`;
}

export function formatUsagePercent(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return '0.0%';
  return `${(ratio * 100).toFixed(1)}%`;
}

export function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function fromDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function dateKeyOf(ts: number): string {
  return toDateKey(new Date(ts));
}

export function formatDateFull(key: string): string {
  return key.replace(/-/g, '.');
}

export function formatDateShort(key: string, todayKey: string): string {
  return key.slice(0, 4) === todayKey.slice(0, 4)
    ? key.slice(5).replace('-', '.')
    : formatDateFull(key);
}

export function formatUpdatedAt(ts: number, now: Date = new Date()): string {
  if (!Number.isFinite(ts) || ts <= 0) return '-';
  const d = new Date(ts);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const key = toDateKey(d);
  const todayKey = toDateKey(now);
  if (key === todayKey) return hm;
  return `${formatDateShort(key, todayKey)} ${hm}`;
}

export function datesBack(todayKey: string, n: number): readonly string[] {
  const today = fromDateKey(todayKey);
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    out.push(toDateKey(d));
  }
  return out;
}

export function summarizeUsageRange(
  data: CliUsageStatsData,
  range: UsageRange,
  todayKey: string = toDateKey(new Date()),
): CliUsageRangeSummary {
  const dates = datesBack(todayKey, USAGE_RANGE_DAYS[range]);
  let hit = 0;
  let miss = 0;
  let output = 0;
  let requests = 0;
  let recordedDays = 0;
  const sessions = new Set<string>();
  const models = new Map<
    string,
    { requests: number; hitKnown: boolean; hit: number; miss: number; output: number }
  >();
  const tools = new Map<string, { calls: number; errors: number }>();
  const skills = new Map<string, { calls: number; lastAt: number }>();
  const dayRows: CliUsageDayRow[] = [];

  for (const key of dates) {
    const day = data.days[key];
    if (!day) {
      dayRows.push({
        dateKey: key,
        recorded: false,
        requests: 0,
        sessions: 0,
        tokens: { hit: 0, miss: 0, output: 0 },
        totalTokens: 0,
      });
      continue;
    }

    recordedDays += 1;
    requests += day.requests;
    hit += day.tokens.hit;
    miss += day.tokens.miss;
    output += day.tokens.output;
    for (const s of day.sessions) sessions.add(s);

    dayRows.push({
      dateKey: key,
      recorded: true,
      requests: day.requests,
      sessions: day.sessions.length,
      tokens: day.tokens,
      totalTokens: tokenTotal(day.tokens),
    });

    for (const [name, m] of Object.entries(day.models)) {
      const cur = models.get(name) ?? {
        requests: 0,
        hitKnown: false,
        hit: 0,
        miss: 0,
        output: 0,
      };
      cur.requests += m.requests;
      cur.hitKnown = cur.hitKnown || m.hitKnown;
      cur.hit += m.tokens.hit;
      cur.miss += m.tokens.miss;
      cur.output += m.tokens.output;
      models.set(name, cur);
    }

    for (const [name, st] of Object.entries(day.tools)) {
      const cur = tools.get(name) ?? { calls: 0, errors: 0 };
      cur.calls += st.calls;
      cur.errors += st.errors;
      tools.set(name, cur);
    }

    for (const [name, sk] of Object.entries(day.skills)) {
      const cur = skills.get(name) ?? { calls: 0, lastAt: 0 };
      cur.calls += sk.calls;
      cur.lastAt = Math.max(cur.lastAt, sk.lastAt);
      skills.set(name, cur);
    }
  }

  const modelRows: CliUsageModelRow[] = [...models.entries()]
    .map(([name, m]) => {
      const tokens: CliUsageTokens = {
        hit: m.hit,
        miss: m.miss,
        output: m.output,
      };
      return {
        name,
        requests: m.requests,
        hitKnown: m.hitKnown,
        tokens,
        total: tokenTotal(tokens),
      };
    })
    .sort((a, b) => b.total - a.total);

  const toolRows: CliUsageToolRow[] = [...tools.entries()]
    .map(([name, st]) => ({ name, calls: st.calls, errors: st.errors }))
    .sort((a, b) => b.calls - a.calls);

  const skillRows: CliUsageSkillRow[] = [...skills.entries()]
    .map(([name, sk]) => ({ name, calls: sk.calls, lastAt: sk.lastAt }))
    .sort((a, b) => b.calls - a.calls);

  const tokens: CliUsageTokens = { hit, miss, output };
  return {
    range,
    dates,
    days: dayRows,
    recordedDays,
    requests,
    tokens,
    totalTokens: tokenTotal(tokens),
    sessions: sessions.size,
    models: modelRows,
    tools: toolRows,
    skills: skillRows,
  };
}

export function renderProgressBar(
  value: number,
  max: number,
  width = 16,
): string {
  const safeWidth = Math.max(4, width);
  if (max <= 0 || value <= 0) return '░'.repeat(safeWidth);
  const ratio = Math.min(1, value / max);
  const filled = Math.max(1, Math.round(ratio * safeWidth));
  return '█'.repeat(filled) + '░'.repeat(safeWidth - filled);
}

const SPARK_CHARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'] as const;

export function renderDailySparkline(
  values: readonly number[],
  maxWidth = 30,
): string {
  if (values.length === 0) return '';
  const bucketCount = Math.min(values.length, Math.max(1, maxWidth));
  const buckets: number[] = [];
  for (let i = 0; i < bucketCount; i++) {
    const start = Math.floor((i * values.length) / bucketCount);
    const end = Math.max(start + 1, Math.floor(((i + 1) * values.length) / bucketCount));
    let sum = 0;
    for (let j = start; j < end; j++) {
      sum += values[j] ?? 0;
    }
    buckets.push(sum);
  }
  const max = Math.max(0, ...buckets);
  if (max <= 0) return '·'.repeat(buckets.length);
  return buckets
    .map((v) => {
      if (v <= 0) return '·';
      const idx = Math.min(
        SPARK_CHARS.length - 1,
        Math.floor((v / max) * (SPARK_CHARS.length - 1)),
      );
      return SPARK_CHARS[idx];
    })
    .join('');
}

export function formatToolDisplayName(name: string): string {
  if (name.startsWith('mcp__')) {
    const rest = name.slice(5);
    const idx = rest.indexOf('__');
    if (idx > 0) {
      return `${rest.slice(0, idx)} · ${rest.slice(idx + 2)}`;
    }
  }
  return name;
}
