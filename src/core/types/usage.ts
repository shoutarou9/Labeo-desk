import type { Usage } from './adapter';

/**
 * Usage log (the Overview page). One record per run and model, written by Labeo for runs it started.
 * Counts, ids and the chat title only: never a prompt, message, file content, credential or account detail.
 */
export interface UsageRecord {
  readonly id: string;
  readonly runId: string;
  /** When the run ended (ISO). */
  readonly at: string;
  readonly agentId: string;
  /** The model as the SDK reported it; the chat's chosen model, or "default", when it reported none. */
  readonly model: string;
  readonly chatId: string;
  readonly chatTitle: string;
  /** Uncached input tokens. */
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
  /** The SDK's own cost estimate. Null when it gave none: Labeo never prices tokens itself. */
  readonly estCostUsd: number | null;
  readonly durationMs: number | null;
  /** Lines added / removed by file edits the agent reported. Null when it reported none. */
  readonly linesAdded: number | null;
  readonly linesRemoved: number | null;
  /** The chat's approval mode for the run; absent on rows recorded before it was kept. */
  readonly mode?: UsageMode | null;
  /** Automatic routing for this session; absent on rows recorded before routing, or with routing off. */
  readonly routing?: UsageRouting;
}

/**
 * Automatic routing of the session that wrote the row (background only, never shown): the turn's tier, who decided it,
 * the step, and whether the turn was escalated or failed over. Never the prompt or the classifier's reason.
 */
export interface UsageRouting {
  readonly tier: 'light' | 'normal' | 'heavy';
  readonly source: 'model' | 'rules';
  readonly step: 'plan' | 'implement';
  readonly escalated: boolean;
  readonly failover: boolean;
  /** Time the tier classification took this turn (ms), model or rules. Absent on continuations (no new classification). */
  readonly classifierMs?: number;
}

export type UsageRange = '7d' | '1m' | '6m' | '1y' | 'all';
export type UsageMode = 'auto-edit' | 'ask';

export const USAGE_PAGE_SIZE = 10;

export interface UsageQuery {
  readonly range: UsageRange;
  /** Null = all agents. */
  readonly agentId: string | null;
  /** Events page, 1-based. */
  readonly page?: number | undefined;
  /** Matches the model or the chat title (case-insensitive). Empty = everything. */
  readonly search?: string | undefined;
}

export interface UsageTotals {
  /** Input + output + cache tokens. */
  readonly tokens: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheTokens: number;
  /** Sum of the estimates the SDKs gave; null when none of the runs had one. */
  readonly costUsd: number | null;
  readonly runs: number;
}

export interface UsageDay {
  /** Local calendar day, `YYYY-MM-DD`. */
  readonly date: string;
  readonly tokens: number;
  readonly runs: number;
  readonly costUsd: number | null;
}

/** One row of the events table: one run and model. */
export interface UsageEvent {
  readonly id: string;
  readonly runId: string;
  readonly at: string;
  readonly agentId: string;
  readonly model: string;
  /** Null for runs recorded before the mode was kept. */
  readonly mode: UsageMode | null;
  readonly tokens: number;
  readonly costUsd: number | null;
  readonly chatId: string;
  readonly chatTitle: string;
  /** False when the chat was deleted: its title is shown but it can't be opened. */
  readonly chatExists: boolean;
}

export interface UsageGroupRow {
  /** Chat id, or project id ('' = no project). */
  readonly id: string;
  readonly title: string;
  readonly exists: boolean;
  readonly tokens: number;
  readonly costUsd: number | null;
  readonly runs: number;
  readonly lastUsed: string;
}

/** Tokens per local day in the range, per agent. */
export interface UsageSeriesDay {
  readonly date: string;
  readonly byAgent: Readonly<Record<string, number>>;
}

export interface UsageStats {
  readonly mostActiveDay: { readonly date: string; readonly tokens: number } | null;
  /** Consecutive days with at least one run, over the heatmap's 12 months. */
  readonly longestStreak: number;
  /** Ends today, or yesterday when today has no run yet. */
  readonly currentStreak: number;
}

/** The model or project with the most tokens in the filtered range. Null when that range has no tokens. */
export interface UsageLeader {
  /**
   * Model id as stored (`default` or `''` means the agent's default), or the project name.
   * `''` for a project means the chat has no project.
   */
  readonly name: string;
  /** Nearest whole percent of the filtered total tokens. */
  readonly share: number;
}

export interface UsageSummary {
  /** True when nothing has been recorded at all (empty state), whatever the filters. */
  readonly empty: boolean;
  readonly totals: UsageTotals;
  /** The previous period of the same length; null for "All" or when nothing was recorded before the range. */
  readonly previous: UsageTotals | null;
  /** Most tokens in the filtered range. Ties break by name. Null when the range has no tokens. */
  readonly topModel: UsageLeader | null;
  /** Same window as `projects`. `name` is `''` when that group has no project. */
  readonly topProject: UsageLeader | null;
  readonly events: { readonly rows: readonly UsageEvent[]; readonly total: number; readonly page: number; readonly pageSize: number };
  /** Grouped totals over the range (search does not apply), most tokens first. */
  readonly chats: readonly UsageGroupRow[];
  readonly projects: readonly UsageGroupRow[];
  readonly series: readonly UsageSeriesDay[];
  /** The heatmap: every day from the Monday 52 weeks back through today (agent filter applies, range doesn't). */
  readonly days: readonly UsageDay[];
  readonly stats: UsageStats;
}

/** What the orchestrator hands over when a run ends. */
export interface UsageRunInput {
  readonly runId: string;
  readonly chatId: string;
  readonly chatTitle: string;
  readonly agentId: string;
  /** When the run ended (ISO). */
  readonly at: string;
  /** The SDK session, to turn session-cumulative readings into this run's own usage. */
  readonly sessionRef: string | null;
  /** The chat's chosen model (null = the agent's default); used only when the SDK names none. */
  readonly requestedModel: string | null;
  readonly usage: Usage;
  /** Lines added / removed by file edits the agent reported; null when it reported none. */
  readonly lines: { readonly add: number; readonly del: number } | null;
  /** The chat's approval mode for this run. */
  readonly mode?: UsageMode | null;
  /** Automatic routing for this session (see UsageRouting). */
  readonly routing?: UsageRouting;
}

