export type UsageRange = '7d' | '30d' | '1y';

export interface CliUsageTokens {
  readonly hit: number;
  readonly miss: number;
  readonly output: number;
}

export interface CliUsageModelStat {
  readonly requests: number;
  readonly hitKnown: boolean;
  readonly tokens: CliUsageTokens;
}

export interface CliUsageToolStat {
  readonly calls: number;
  readonly errors: number;
}

export interface CliUsageSkillStat {
  readonly calls: number;
  readonly lastAt: number;
}

export interface CliUsageDayData {
  readonly requests: number;
  readonly tokens: CliUsageTokens;
  readonly models: Readonly<Record<string, CliUsageModelStat>>;
  readonly tools: Readonly<Record<string, CliUsageToolStat>>;
  readonly skills: Readonly<Record<string, CliUsageSkillStat>>;
  readonly sessions: readonly string[];
}

export interface CliUsageTotals {
  readonly requests: number;
  readonly tokens: CliUsageTokens;
  readonly sessions: number;
  readonly days: number;
}

export interface CliUsageStatsData {
  readonly since: string | null;
  readonly updatedAt: number;
  readonly totals: CliUsageTotals;
  readonly days: Readonly<Record<string, CliUsageDayData>>;
}

export interface CliUsageModelRow {
  readonly name: string;
  readonly requests: number;
  readonly hitKnown: boolean;
  readonly tokens: CliUsageTokens;
  readonly total: number;
}

export interface CliUsageToolRow {
  readonly name: string;
  readonly calls: number;
  readonly errors: number;
}

export interface CliUsageSkillRow {
  readonly name: string;
  readonly calls: number;
  readonly lastAt: number;
}

export interface CliUsageDayRow {
  readonly dateKey: string;
  readonly recorded: boolean;
  readonly requests: number;
  readonly sessions: number;
  readonly tokens: CliUsageTokens;
  readonly totalTokens: number;
}

export interface CliUsageRangeSummary {
  readonly range: UsageRange;
  readonly dates: readonly string[];
  readonly days: readonly CliUsageDayRow[];
  readonly recordedDays: number;
  readonly requests: number;
  readonly tokens: CliUsageTokens;
  readonly totalTokens: number;
  readonly sessions: number;
  readonly models: readonly CliUsageModelRow[];
  readonly tools: readonly CliUsageToolRow[];
  readonly skills: readonly CliUsageSkillRow[];
}

export interface UsageStatsService {
  getUsageStats(): Promise<CliUsageStatsData>;
  clearUsageStats(): Promise<void>;
}
