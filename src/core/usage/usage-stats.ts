// Usage aggregation for the Overview page. Pure: records in, summary out. Days are local calendar days.
import type { ModelTokenUsage } from '../types/adapter';
import {
  USAGE_PAGE_SIZE, type UsageDay, type UsageEvent, type UsageGroupRow, type UsageQuery, type UsageRange, type UsageRecord,
  type UsageLeader, type UsageSeriesDay, type UsageSummary, type UsageTotals,
} from '../types/usage';

const pad = (n: number) => String(n).padStart(2, '0');

/** Local `YYYY-MM-DD` of a date. */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/** First local day the range includes (today counts as one day), or null for all time. */
export function rangeStart(range: UsageRange, now: Date): Date | null {
  const today = startOfDay(now);
  if (range === '7d') return addDays(today, -6);
  if (range === '1m') return addDays(today, -29);
  if (range === '6m') return addDays(today, -181);
  if (range === '1y') return addDays(today, -364);
  return null;
}

/** The heatmap's first day: the Monday 52 weeks before this week's Monday. */
export function heatmapStart(now: Date): Date {
  const today = startOfDay(now);
  const sinceMonday = (today.getDay() + 6) % 7;
  return addDays(today, -sinceMonday - 52 * 7);
}

export const tokensOf = (r: Pick<UsageRecord, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>): number =>
  r.inputTokens + r.outputTokens + (r.cacheReadTokens ?? 0) + (r.cacheWriteTokens ?? 0);

const addCost = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : a + b);

/**
 * A session-cumulative reading minus the previous run's reading of the same session and model. A counter that went
 * down (the session was cleared, or it is a different session) restarts: the current reading is the run's own.
 */
export function deltaOf(current: ModelTokenUsage, previous: ModelTokenUsage | null): ModelTokenUsage {
  if (!previous) return current;
  const sub = (a: number | null, b: number | null): number | null | undefined => (a === null ? null : b === null ? a : a >= b ? a - b : undefined);
  const parts = {
    inputTokens: sub(current.inputTokens, previous.inputTokens),
    outputTokens: sub(current.outputTokens, previous.outputTokens),
    cacheReadTokens: sub(current.cacheReadTokens, previous.cacheReadTokens),
    cacheWriteTokens: sub(current.cacheWriteTokens, previous.cacheWriteTokens),
    estCostUsd: sub(current.estCostUsd, previous.estCostUsd),
  };
  if (Object.values(parts).some((v) => v === undefined)) return current;
  return {
    model: current.model,
    inputTokens: parts.inputTokens as number, outputTokens: parts.outputTokens as number,
    cacheReadTokens: parts.cacheReadTokens as number | null, cacheWriteTokens: parts.cacheWriteTokens as number | null,
    estCostUsd: parts.estCostUsd === null || parts.estCostUsd === undefined ? null : Math.max(0, parts.estCostUsd),
  };
}

/** Highest token count. Equal counts break toward the name that sorts first. Null when nothing has tokens. */
function leaderOf(items: readonly { readonly name: string; readonly tokens: number }[], total: number): UsageLeader | null {
  if (total <= 0) return null;
  let best: { name: string; tokens: number } | null = null;
  for (const item of items) {
    if (item.tokens <= 0) continue;
    if (!best || item.tokens > best.tokens || (item.tokens === best.tokens && item.name.localeCompare(best.name) < 0)) best = item;
  }
  return best ? { name: best.name, share: Math.round((best.tokens / total) * 100) } : null;
}

function totalsOf(records: readonly UsageRecord[]): UsageTotals {
  let inputTokens = 0; let outputTokens = 0; let cacheTokens = 0; let costUsd: number | null = null;
  const runs = new Set<string>();
  for (const r of records) {
    inputTokens += r.inputTokens; outputTokens += r.outputTokens; cacheTokens += (r.cacheReadTokens ?? 0) + (r.cacheWriteTokens ?? 0);
    costUsd = addCost(costUsd, r.estCostUsd);
    runs.add(r.runId);
  }
  return { tokens: inputTokens + outputTokens + cacheTokens, inputTokens, outputTokens, cacheTokens, costUsd, runs: runs.size };
}

/** Per local day: tokens, distinct runs and cost. */
export function byDay(records: readonly UsageRecord[]): Map<string, { tokens: number; runs: Set<string>; costUsd: number | null }> {
  const m = new Map<string, { tokens: number; runs: Set<string>; costUsd: number | null }>();
  for (const r of records) {
    const k = dayKey(new Date(r.at));
    const e = m.get(k) ?? { tokens: 0, runs: new Set<string>(), costUsd: null };
    e.tokens += tokensOf(r); e.runs.add(r.runId); e.costUsd = addCost(e.costUsd, r.estCostUsd);
    m.set(k, e);
  }
  return m;
}

/** Longest run of consecutive active days, and the run ending today (or yesterday when today has none yet). */
export function streaks(activeDays: ReadonlySet<string>, now: Date): { longest: number; current: number } {
  const sorted = [...activeDays].sort();
  let longest = 0; let run = 0; let prev: string | null = null;
  const nextDay = (k: string) => { const [y, m, d] = k.split('-').map(Number) as [number, number, number]; return dayKey(new Date(y, m - 1, d + 1)); };
  for (const d of sorted) {
    run = prev !== null && nextDay(prev) === d ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = d;
  }
  let day = startOfDay(now);
  if (!activeDays.has(dayKey(day))) day = addDays(day, -1);
  let current = 0;
  while (activeDays.has(dayKey(day))) { current += 1; day = addDays(day, -1); }
  return { longest, current };
}

export interface ChatInfo {
  readonly title: string;
  readonly projectId: string | null;
  readonly projectName: string | null;
}

export interface SummarizeOptions {
  readonly now: Date;
  /** The chat's current title and project, or null when it no longer exists. Absent: the recorded title, assumed to exist. */
  readonly chat?: (chatId: string) => ChatInfo | null;
}

const daysBetween = (a: Date, b: Date) => Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / 86_400_000);

function group(records: readonly UsageRecord[], keyOf: (r: UsageRecord) => string, label: (key: string, latest: UsageRecord) => { title: string; exists: boolean }): UsageGroupRow[] {
  const m = new Map<string, UsageRecord[]>();
  for (const r of records) { const k = keyOf(r); const g = m.get(k); if (g) g.push(r); else m.set(k, [r]); }
  return [...m.entries()].map(([id, rs]) => {
    const t = totalsOf(rs);
    const latest = rs.reduce((a, b) => (b.at > a.at ? b : a));
    return { id, ...label(id, latest), tokens: t.tokens, costUsd: t.costUsd, runs: t.runs, lastUsed: latest.at };
  }).sort((a, b) => b.tokens - a.tokens || (b.lastUsed > a.lastUsed ? 1 : b.lastUsed < a.lastUsed ? -1 : 0));
}

export function summarizeUsage(all: readonly UsageRecord[], q: UsageQuery, o: SummarizeOptions): UsageSummary {
  const byAgent = q.agentId === null ? all : all.filter((r) => r.agentId === q.agentId);
  const today = startOfDay(o.now);
  const from = rangeStart(q.range, o.now);
  const inRange = from === null ? byAgent : byAgent.filter((r) => new Date(r.at).getTime() >= from.getTime());
  const totals = totalsOf(inRange);

  // The previous period of the same length, ending where the range starts.
  let previous: UsageTotals | null = null;
  if (from !== null) {
    const prevFrom = addDays(from, -(daysBetween(from, today) + 1)).getTime();
    const prev = byAgent.filter((r) => { const t = new Date(r.at).getTime(); return t >= prevFrom && t < from.getTime(); });
    previous = prev.length > 0 ? totalsOf(prev) : null;
  }

  const chatCache = new Map<string, ChatInfo | null>();
  const chatOf = (id: string, latest: UsageRecord): ChatInfo | null => {
    if (!chatCache.has(id)) chatCache.set(id, o.chat ? o.chat(id) : { title: latest.chatTitle, projectId: null, projectName: null });
    return chatCache.get(id)!;
  };
  const latestByChat = new Map<string, UsageRecord>();
  for (const r of inRange) { const l = latestByChat.get(r.chatId); if (!l || r.at > l.at) latestByChat.set(r.chatId, r); }
  const titleOf = (r: UsageRecord) => chatOf(r.chatId, latestByChat.get(r.chatId) ?? r)?.title || r.chatTitle;

  // Events: newest first, searched by model or chat title, one page.
  const needle = (q.search ?? '').trim().toLowerCase();
  const matched = [...inRange]
    .sort((a, b) => (b.at > a.at ? 1 : b.at < a.at ? -1 : 0))
    .filter((r) => !needle || r.model.toLowerCase().includes(needle) || titleOf(r).toLowerCase().includes(needle));
  const pages = Math.max(1, Math.ceil(matched.length / USAGE_PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Math.floor(q.page ?? 1)));
  const rows: UsageEvent[] = matched.slice((page - 1) * USAGE_PAGE_SIZE, page * USAGE_PAGE_SIZE).map((r) => ({
    id: r.id, runId: r.runId, at: r.at, agentId: r.agentId, model: r.model, mode: r.mode ?? null,
    tokens: tokensOf(r), costUsd: r.estCostUsd, chatId: r.chatId, chatTitle: titleOf(r), chatExists: chatOf(r.chatId, r) !== null,
  }));

  const chats = group(inRange, (r) => r.chatId, (id, latest) => { const c = chatOf(id, latest); return { title: c?.title || latest.chatTitle, exists: c !== null }; });
  const projects = group(inRange, (r) => chatOf(r.chatId, latestByChat.get(r.chatId) ?? r)?.projectId ?? '', (id, latest) => {
    const c = chatOf(latest.chatId, latest);
    return { title: id ? c?.projectName ?? '' : '', exists: id !== '' };
  });
  const modelTokens = new Map<string, number>();
  for (const r of inRange) modelTokens.set(r.model, (modelTokens.get(r.model) ?? 0) + tokensOf(r));
  const topModel = leaderOf([...modelTokens].map(([name, tokens]) => ({ name, tokens })), totals.tokens);
  const topProject = leaderOf(projects.map((p) => ({ name: p.id ? p.title : '', tokens: p.tokens })), totals.tokens);

  // Tokens per day in the range, per agent ("All" starts at the first record).
  const seriesFrom = from ?? (byAgent.length > 0 ? startOfDay(new Date(byAgent.reduce((a, b) => (b.at < a ? b.at : a), byAgent[0]!.at))) : today);
  const perDay = new Map<string, Record<string, number>>();
  for (const r of inRange) {
    const k = dayKey(new Date(r.at));
    const e = perDay.get(k) ?? {};
    e[r.agentId] = (e[r.agentId] ?? 0) + tokensOf(r);
    perDay.set(k, e);
  }
  const series: UsageSeriesDay[] = [];
  for (let d = seriesFrom; d.getTime() <= today.getTime(); d = addDays(d, 1)) series.push({ date: dayKey(d), byAgent: perDay.get(dayKey(d)) ?? {} });

  // Heatmap and its stats: agent filter only, a fixed 12-month window.
  const allDays = byDay(byAgent);
  const days: UsageDay[] = [];
  const active = new Set<string>();
  let mostActiveDay: UsageSummary['stats']['mostActiveDay'] = null;
  for (let d = heatmapStart(o.now); d.getTime() <= today.getTime(); d = addDays(d, 1)) {
    const k = dayKey(d);
    const e = allDays.get(k);
    days.push({ date: k, tokens: e?.tokens ?? 0, runs: e?.runs.size ?? 0, costUsd: e?.costUsd ?? null });
    if (e) {
      active.add(k);
      if (!mostActiveDay || e.tokens > mostActiveDay.tokens || (e.tokens === mostActiveDay.tokens && k > mostActiveDay.date)) mostActiveDay = { date: k, tokens: e.tokens };
    }
  }
  const st = streaks(active, o.now);

  return {
    empty: all.length === 0, totals, previous, topModel, topProject,
    events: { rows, total: matched.length, page, pageSize: USAGE_PAGE_SIZE },
    chats, projects, series, days,
    stats: { mostActiveDay, longestStreak: st.longest, currentStreak: st.current },
  };
}
