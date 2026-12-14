import { describe, expect, it } from 'vitest';
import type { UsageRecord } from '../types/usage';
import { dayKey, deltaOf, heatmapStart, streaks, summarizeUsage } from './usage-stats';

// Local times, so day bucketing matches the machine's calendar in any time zone.
const NOW = new Date(2026, 10, 25, 15, 0); // Wed 25 Nov 2026
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();
let n = 0;
const rec = (o: Partial<UsageRecord> & { at: string }): UsageRecord => ({
  id: `u${++n}`, runId: `r${n}`, agentId: 'agent-a', model: 'model-x', chatId: 'chat-1', chatTitle: 'Chat one',
  inputTokens: 100, outputTokens: 50, cacheReadTokens: 30, cacheWriteTokens: 20, estCostUsd: 0.5, durationMs: null, linesAdded: null, linesRemoved: null,
  ...o,
});

describe('usage aggregation', () => {
  const records: UsageRecord[] = [
    rec({ at: at(2026, 11, 25), mode: 'auto-edit' }),
    rec({ at: at(2026, 11, 25, 18), model: 'model-y', chatId: 'chat-2', chatTitle: 'Chat two', estCostUsd: null }),
    rec({ at: at(2026, 11, 24), agentId: 'agent-b', model: 'model-z', inputTokens: 1000, cacheReadTokens: null, cacheWriteTokens: null, estCostUsd: 2 }),
    rec({ at: at(2026, 11, 10) }),
    rec({ at: at(2026, 6, 1), inputTokens: 5000 }),
    rec({ at: at(2024, 1, 1) }),
  ];

  it('totals over the range; no estimate from the SDK stays "none", never 0', () => {
    const s = summarizeUsage(records, { range: '1m', agentId: null }, { now: NOW });
    expect(s.empty).toBe(false);
    expect(s.totals).toEqual({ tokens: 200 + 200 + 1050 + 200, inputTokens: 1300, outputTokens: 200, cacheTokens: 150, costUsd: 3, runs: 4 });
    expect(s.events.rows.find((e) => e.model === 'model-y')!.costUsd).toBeNull();
  });

  it('range filter changes totals; agent filter narrows them', () => {
    expect(summarizeUsage(records, { range: '7d', agentId: null }, { now: NOW }).totals.runs).toBe(3);
    expect(summarizeUsage(records, { range: '1m', agentId: null }, { now: NOW }).totals.runs).toBe(4);
    expect(summarizeUsage(records, { range: '6m', agentId: null }, { now: NOW }).totals.runs).toBe(5);
    expect(summarizeUsage(records, { range: '1y', agentId: null }, { now: NOW }).totals.runs).toBe(5);
    expect(summarizeUsage(records, { range: 'all', agentId: null }, { now: NOW }).totals.runs).toBe(6);
    const b = summarizeUsage(records, { range: 'all', agentId: 'agent-b' }, { now: NOW });
    expect(b.totals.runs).toBe(1);
    expect(b.days.find((d) => d.date === '2026-11-25')!.runs).toBe(0);
    const none = summarizeUsage(records, { range: '7d', agentId: 'agent-c' }, { now: NOW });
    expect(none.empty).toBe(false);
    expect(none.events.rows).toEqual([]);
    expect(summarizeUsage([], { range: 'all', agentId: null }, { now: NOW }).empty).toBe(true);
  });

  it('previous period of the same length; null for All or when nothing came before', () => {
    // 7d = 19..25 Nov; previous = 12..18 Nov: nothing there.
    expect(summarizeUsage(records, { range: '7d', agentId: null }, { now: NOW }).previous).toBeNull();
    const s1y = summarizeUsage([...records, rec({ at: at(2025, 6, 1) })], { range: '1y', agentId: null }, { now: NOW });
    expect(s1y.previous?.runs).toBe(1);
    expect(summarizeUsage(records, { range: 'all', agentId: null }, { now: NOW }).previous).toBeNull();
  });

  it('events: newest first, mode kept, paged by 10, searched by model or chat title', () => {
    const many = Array.from({ length: 23 }, (_, k) => rec({ at: at(2026, 11, 25, 0), runId: `p${k}`, id: `e${k}`, model: k % 2 ? 'odd-model' : 'even-model', chatTitle: k === 3 ? 'Fix login' : 'Other', chatId: k === 3 ? 'chat-login' : 'chat-1' }))
      .map((r, k) => ({ ...r, at: new Date(2026, 10, 25, 0, k).toISOString() }));
    const p1 = summarizeUsage(many, { range: '7d', agentId: null }, { now: NOW });
    expect(p1.events).toMatchObject({ total: 23, page: 1, pageSize: 10 });
    expect(p1.events.rows).toHaveLength(10);
    expect(p1.events.rows[0]!.id).toBe('e22');
    const p3 = summarizeUsage(many, { range: '7d', agentId: null, page: 3 }, { now: NOW });
    expect(p3.events.rows.map((e) => e.id)).toEqual(['e2', 'e1', 'e0']);
    expect(summarizeUsage(many, { range: '7d', agentId: null, page: 99 }, { now: NOW }).events.page).toBe(3);
    expect(summarizeUsage(many, { range: '7d', agentId: null, search: 'ODD' }, { now: NOW }).events.total).toBe(11);
    expect(summarizeUsage(many, { range: '7d', agentId: null, search: 'login' }, { now: NOW }).events.rows.map((e) => e.id)).toEqual(['e3']);
    const s = summarizeUsage(records, { range: '7d', agentId: null }, { now: NOW });
    expect(s.events.rows.map((e) => e.mode)).toEqual([null, 'auto-edit', null]);
  });

  it('by chat and by project, with live titles; a deleted chat is marked', () => {
    const s = summarizeUsage(records, { range: '7d', agentId: null }, {
      now: NOW, chat: (id) => (id === 'chat-1' ? { title: 'Renamed', projectId: 'p1', projectName: 'Shop' } : null),
    });
    expect(s.chats.find((c) => c.id === 'chat-1')).toMatchObject({ title: 'Renamed', exists: true, runs: 2, tokens: 1250 });
    expect(s.chats.find((c) => c.id === 'chat-2')).toMatchObject({ title: 'Chat two', exists: false });
    expect(s.projects.find((p) => p.id === 'p1')).toMatchObject({ title: 'Shop', runs: 2 });
    expect(s.projects.find((p) => p.id === '')).toMatchObject({ exists: false, runs: 1 });
  });

  it('series: one entry per day of the range, tokens per agent', () => {
    const s = summarizeUsage(records, { range: '7d', agentId: null }, { now: NOW });
    expect(s.series.map((d) => d.date)).toEqual(['2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25']);
    expect(s.series.at(-1)!.byAgent).toEqual({ 'agent-a': 400 });
    expect(s.series.at(-2)!.byAgent).toEqual({ 'agent-b': 1050 });
  });

  it('top model and top project by tokens in the filtered range; ties break by name; none when there are no tokens', () => {
    const flat = { outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estCostUsd: null };
    const chat = (id: string) => {
      if (id === 'c-a') return { title: 'A', projectId: 'p-zoo', projectName: 'Zoo' };
      if (id === 'c-b') return { title: 'B', projectId: 'p-alpha', projectName: 'Alpha' };
      return null;
    };
    const rows = [
      rec({ at: at(2026, 11, 25), model: 'zeta', inputTokens: 100, chatId: 'c-b', ...flat }),
      rec({ at: at(2026, 11, 25), model: 'alpha', inputTokens: 100, chatId: 'c-a', ...flat }),
      rec({ at: at(2026, 11, 24), model: 'zeta', inputTokens: 50, chatId: 'c-none', ...flat }),
      rec({ at: at(2026, 11, 10), model: 'old', inputTokens: 9999, chatId: 'c-a', ...flat }),
      rec({ at: at(2026, 11, 25), model: 'zeta', inputTokens: 10, agentId: 'other', chatId: 'c-a', ...flat }),
    ];
    const s = summarizeUsage(rows, { range: '7d', agentId: 'agent-a' }, { now: NOW, chat });
    expect(s.topModel).toEqual({ name: 'zeta', share: 60 });
    expect(s.topProject).toEqual({ name: 'Alpha', share: 40 });
    const tied = [
      rec({ at: at(2026, 11, 25), model: 'beta', inputTokens: 40, chatId: 'c-a', ...flat }),
      rec({ at: at(2026, 11, 25), model: 'alpha', inputTokens: 40, chatId: 'c-b', ...flat }),
    ];
    expect(summarizeUsage(tied, { range: '7d', agentId: null }, { now: NOW, chat }).topModel).toEqual({ name: 'alpha', share: 50 });
    const noProject = [
      rec({ at: at(2026, 11, 25), model: 'default', inputTokens: 30, chatId: 'gone', ...flat }),
      rec({ at: at(2026, 11, 25), model: '', inputTokens: 10, chatId: 'c-a', ...flat }),
    ];
    const np = summarizeUsage(noProject, { range: '7d', agentId: null }, { now: NOW, chat });
    expect(np.topModel).toEqual({ name: 'default', share: 75 });
    expect(np.topProject).toEqual({ name: '', share: 75 });
    const none = summarizeUsage(rows, { range: '7d', agentId: 'missing' }, { now: NOW, chat });
    expect(none.topModel).toBeNull();
    expect(none.topProject).toBeNull();
    expect(summarizeUsage([], { range: 'all', agentId: null }, { now: NOW }).topModel).toBeNull();
    expect(summarizeUsage([], { range: 'all', agentId: null }, { now: NOW }).topProject).toBeNull();
    const zero = [rec({ at: at(2026, 11, 25), inputTokens: 0, ...flat })];
    expect(summarizeUsage(zero, { range: '7d', agentId: null }, { now: NOW }).topModel).toBeNull();
  });

  it('heatmap: a Monday-aligned 12-month grid through today; stats over it', () => {
    const s = summarizeUsage(records, { range: '7d', agentId: null }, { now: NOW });
    expect(s.days[0]!.date).toBe(dayKey(heatmapStart(NOW)));
    expect(new Date(heatmapStart(NOW)).getDay()).toBe(1);
    expect(s.days.at(-1)).toEqual({ date: '2026-11-25', tokens: 400, runs: 2, costUsd: 0.5 });
    expect(s.days.find((d) => d.date === '2026-06-01')!.tokens).toBe(5100);
    expect(s.stats).toEqual({ mostActiveDay: { date: '2026-06-01', tokens: 5100 }, longestStreak: 2, currentStreak: 2 });
  });
});

describe('streaks', () => {
  const set = (...d: string[]) => new Set(d);
  it('counts consecutive days across month ends; current starts today or yesterday', () => {
    expect(streaks(set('2026-10-30', '2026-10-31', '2026-11-01', '2026-11-03'), NOW)).toEqual({ longest: 3, current: 0 });
    expect(streaks(set('2026-11-23', '2026-11-24'), NOW)).toEqual({ longest: 2, current: 2 }); // today not active yet
    expect(streaks(set('2026-11-23', '2026-11-25'), NOW)).toEqual({ longest: 1, current: 1 });
    expect(streaks(set(), NOW)).toEqual({ longest: 0, current: 0 });
  });
});

describe('session-cumulative readings', () => {
  const r = (i: number, o: number, c: number | null) => ({ model: 'm', inputTokens: i, outputTokens: o, cacheReadTokens: 5, cacheWriteTokens: null, estCostUsd: c });
  it('subtracts the previous reading of the same session; a counter going down restarts', () => {
    expect(deltaOf(r(100, 50, 0.3), null)).toEqual(r(100, 50, 0.3));
    expect(deltaOf(r(150, 80, 0.5), r(100, 50, 0.3))).toEqual({ ...r(50, 30, 0.2), cacheReadTokens: 0, estCostUsd: expect.closeTo(0.2) });
    expect(deltaOf(r(20, 10, 0.1), r(100, 50, 0.3))).toEqual(r(20, 10, 0.1));
  });
});
