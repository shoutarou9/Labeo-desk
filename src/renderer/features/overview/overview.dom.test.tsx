// @vitest-environment happy-dom
// Overview page: stats with deltas, range/agent filters, events with pagination and search, by chat, chart, heatmap, empty state.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AgentView } from '../../../core/types/task-view';
import type { UsageEvent, UsageQuery, UsageSummary } from '../../../core/types/usage';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { chartTicks, heatLevel, heatmapDays, monotonePath, Overview, pageList, percentChange, sortGroups } from './Overview';

const agent = (id: string, displayName: string, mark: AgentView['mark']): AgentView => ({ id: id as never, displayName, mark, hasUsagePage: true } as unknown as AgentView);
const AGENTS = [agent('claude-code', 'Claude Code', 'claude'), agent('cursor-cli', 'Cursor', 'cursor')];

const day = (date: string, tokens = 0, runs = 0) => ({ date, tokens, runs, costUsd: null });
const event = (k: number, o: Partial<UsageEvent> = {}): UsageEvent => ({
  id: `e${k}`, runId: `r${k}`, at: new Date(2026, 10, 25, 10, k).toISOString(), agentId: 'claude-code', model: 'model-x', mode: 'auto-edit',
  tokens: 1000, costUsd: 0.25, chatId: 'chat-1', chatTitle: 'Fix login', chatExists: true, ...o,
});
const totals = (tokens: number, costUsd: number | null, runs: number) => ({ tokens, inputTokens: tokens, outputTokens: 0, cacheTokens: 0, costUsd, runs });

/** A fake main: totals depend on the range, events are paged by 10 out of 23. */
function summary(q: UsageQuery): UsageSummary {
  const all = Array.from({ length: 23 }, (_, k) => event(22 - k, k === 0 ? { agentId: 'cursor-cli', model: 'composer', costUsd: null, mode: 'ask', chatTitle: 'Old chat', chatExists: false, chatId: 'chat-2' } : {}));
  const matched = q.search ? all.filter((e) => e.model.includes(q.search!) || e.chatTitle.includes(q.search!)) : all;
  const page = q.page ?? 1;
  return {
    empty: false,
    totals: q.range === '7d' ? totals(10_000, 2, 10) : totals(50_000, 10, 40),
    previous: q.range === '7d' ? totals(5_000, 4, 5) : null,
    events: { rows: matched.slice((page - 1) * 10, page * 10), total: matched.length, page, pageSize: 10 },
    chats: [
      { id: 'chat-1', title: 'Fix login', exists: true, tokens: 9000, costUsd: 2, runs: 9, lastUsed: '2026-11-25T10:00:00.000Z' },
      { id: 'chat-2', title: 'Old chat', exists: false, tokens: 1000, costUsd: null, runs: 1, lastUsed: '2026-11-24T10:00:00.000Z' },
    ],
    projects: [{ id: 'p1', title: 'Shop', exists: true, tokens: 10_000, costUsd: 2, runs: 10, lastUsed: '2026-11-25T10:00:00.000Z' }],
    topModel: q.range === '7d' ? { name: 'claude-opus-4-5-20251101-very-long-name', share: 62 } : { name: 'default', share: 100 },
    topProject: q.range === '7d' ? { name: 'A very long project name that must truncate', share: 80 } : { name: '', share: 100 },
    series: [{ date: '2026-11-24', byAgent: { 'cursor-cli': 1000 } }, { date: '2026-11-25', byAgent: { 'claude-code': 9000 } }],
    days: [day('2026-11-23'), day('2026-11-24', 1000, 1), day('2026-11-25', 4000, 2)],
    stats: { mostActiveDay: { date: '2026-11-25', tokens: 4000 }, longestStreak: 2, currentStreak: 1 },
  };
}

let api: FakeApi;
let queries: UsageQuery[];
beforeEach(() => {
  api = installFakeApi();
  queries = [];
  api.respond('usage:summary', (q) => { queries.push(q); return summary(q); });
});
afterEach(() => cleanup());

describe('overview page', () => {
  it('defaults to 7d and shows the four stat tiles with change vs the previous period', async () => {
    render(<Overview agents={AGENTS} onOpenChat={() => {}} />);
    expect((await screen.findByTestId('usage-total-value')).textContent).toBe('10K');
    expect(queries[0]).toEqual({ range: '7d', agentId: null, page: 1 });
    expect(screen.getByTestId('usage-cost-value').textContent).toBe('$2.00');
    const model = screen.getByTestId('usage-top-model-value');
    expect(model.textContent).toBe('claude-opus-4-5-20251101-very-long-name');
    expect(model.getAttribute('title')).toBe('claude-opus-4-5-20251101-very-long-name');
    expect(model.className).toContain('ov-tile-name');
    expect(screen.getByTestId('usage-top-model-share').textContent).toBe('62% of tokens');
    expect(screen.getByTestId('usage-top-model').textContent).toContain('Top model');
    const project = screen.getByTestId('usage-top-project-value');
    expect(project.textContent).toBe('A very long project name that must truncate');
    expect(project.getAttribute('title')).toBe('A very long project name that must truncate');
    expect(screen.getByTestId('usage-top-project-share').textContent).toBe('80% of tokens');
    expect(screen.getByTestId('usage-total-change').textContent).toBe('100%');
    expect(screen.getByTestId('usage-total-change').className).toContain('ov-change-up');
    // Cost went down: muted red, with the magnitude only.
    expect(screen.getByTestId('usage-cost-change').className).toContain('ov-change-down');
    expect(screen.getByTestId('usage-cost-change').textContent).toBe('50%');
  });

  it('range filter queries again and changes totals; no previous data hides the change', async () => {
    render(<Overview agents={AGENTS} onOpenChat={() => {}} />);
    await screen.findByTestId('usage-total-value');
    await act(async () => { fireEvent.click(screen.getByTestId('usage-range-1m')); });
    await waitFor(() => expect(screen.getByTestId('usage-total-value').textContent).toBe('50K'));
    expect(queries.at(-1)).toMatchObject({ range: '1m', agentId: null });
    expect(screen.queryByTestId('usage-total-change')).toBeNull();
    expect(screen.getByTestId('usage-top-model-value').textContent).toBe('Default');
    expect(screen.getByTestId('usage-top-project-value').textContent).toBe('No project');
    expect(screen.getByTestId('usage-top-project-value').getAttribute('title')).toBe('No project');
    await act(async () => { fireEvent.click(screen.getByTestId('usage-agent-menu')); });
    await act(async () => { fireEvent.click(screen.getByTestId('usage-agent-cursor-cli')); });
    await waitFor(() => expect(queries.at(-1)).toMatchObject({ range: '1m', agentId: 'cursor-cli', page: 1 }));
  });

  it('events: 10 rows a page with numbered pagination; unknown cost and deleted chats', async () => {
    const opened: string[] = [];
    render(<Overview agents={AGENTS} onOpenChat={(id) => opened.push(id)} />);
    await screen.findByTestId('usage-events');
    expect(screen.getAllByTestId('usage-event')).toHaveLength(10);
    expect(screen.getByTestId('usage-page-1').getAttribute('aria-current')).toBe('page');
    expect(screen.getByTestId('usage-page-3')).toBeTruthy();
    const first = screen.getAllByTestId('usage-event')[0]!;
    expect(first.textContent).toContain('Cursor');
    expect(first.textContent).toContain('—'); // no cost estimate
    expect(first.textContent).toContain('Ask');
    expect(first.textContent).toContain('Old chat (deleted)');
    expect(first.textContent).toMatch(/2026-11-25 10:22/);
    fireEvent.click(screen.getAllByRole('button', { name: 'Open Fix login' })[0]!);
    expect(opened).toEqual(['chat-1']);
    await act(async () => { fireEvent.click(screen.getByTestId('usage-page-3')); });
    await waitFor(() => expect(screen.getAllByTestId('usage-event')).toHaveLength(3));
    expect(queries.at(-1)).toMatchObject({ page: 3 });
    expect(screen.getByTestId('usage-page-next').hasAttribute('disabled')).toBe(true);
  });

  it('search queries by model or chat and goes back to page 1', async () => {
    render(<Overview agents={AGENTS} onOpenChat={() => {}} />);
    await screen.findByTestId('usage-events');
    await act(async () => { fireEvent.click(screen.getByTestId('usage-page-2')); });
    fireEvent.change(screen.getByTestId('usage-search'), { target: { value: 'composer' } });
    await waitFor(() => expect(queries.at(-1)).toMatchObject({ search: 'composer', page: 1 }));
    await waitFor(() => expect(screen.getAllByTestId('usage-event')).toHaveLength(1));
    expect(screen.queryByTestId('usage-pages')).toBeNull();
  });

  it('by chat and by project tables, sortable', async () => {
    render(<Overview agents={AGENTS} onOpenChat={() => {}} />);
    await screen.findByTestId('usage-events');
    fireEvent.click(screen.getByTestId('usage-tab-chats'));
    const rows = () => screen.getAllByTestId('usage-chats-row').map((r) => r.textContent);
    expect(rows()[0]).toContain('Fix login');
    fireEvent.click(screen.getByTestId('usage-sort-tokens'));
    expect(rows()[0]).toContain('Old chat');
    fireEvent.click(screen.getByTestId('usage-group-by-projects'));
    expect(screen.getAllByTestId('usage-projects-row')[0]!.textContent).toContain('Shop');
  });

  it('chart: one line per agent with a legend and a hover tooltip; heatmap with stats', async () => {
    render(<Overview agents={AGENTS} onOpenChat={() => {}} />);
    await screen.findByTestId('usage-chart');
    expect(screen.getByTestId('usage-line-claude-code').getAttribute('stroke')).toBe('var(--usage-claude)');
    expect(screen.getByTestId('usage-line-cursor-cli').getAttribute('stroke')).toBe('var(--accent-solid)');
    // Smooth curves, not straight segments.
    expect(screen.getByTestId('usage-line-claude-code').getAttribute('d')).toContain('C');
    fireEvent.mouseEnter(screen.getByTestId('usage-chart-day-2026-11-25'));
    expect(screen.getByTestId('usage-chart-tip').textContent).toContain('Claude Code: 9,000');
    expect(screen.getByTestId('usage-day-2026-11-25').getAttribute('data-level')).toBe('4');
    expect(screen.getByTestId('usage-longest').textContent).toBe('2 days');
    expect(screen.getByTestId('usage-current').textContent).toBe('1 day');
  });

  it('zero usage: full layout with zero tiles, flat chart, empty heatmap, "No runs yet", and a footer with the note and View usage buttons', async () => {
    const days = Array.from({ length: 365 }, (_, k) => { const d = new Date(2025, 10, 26 + k); return day(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`); });
    api.respond('usage:summary', {
      empty: true, totals: totals(0, null, 0), previous: null, events: { rows: [], total: 0, page: 1, pageSize: 10 }, chats: [], projects: [],
      series: [{ date: '2026-11-24', byAgent: {} }, { date: '2026-11-25', byAgent: {} }], days,
      topModel: null, topProject: null,
      stats: { mostActiveDay: null, longestStreak: 0, currentStreak: 0 },
    });
    api.respond('agents:open-usage', true);
    render(<Overview agents={AGENTS} onOpenChat={() => {}} />);
    await screen.findByTestId('usage-stats');
    expect(screen.queryByTestId('usage-empty')).toBeNull();
    expect(screen.getByTestId('usage-total-value').textContent).toBe('0');
    expect(screen.getByTestId('usage-cost-value').textContent).toBe('—');
    expect(screen.getByTestId('usage-top-model-value').textContent).toBe('—');
    expect(screen.getByTestId('usage-top-project-value').textContent).toBe('—');
    expect(screen.queryByTestId('usage-top-model-share')).toBeNull();
    expect(screen.queryByTestId('usage-total-change')).toBeNull();
    // Chart: axes, flat zero line, muted caption.
    expect(screen.getByTestId('usage-chart')).toBeTruthy();
    expect(screen.getByTestId('usage-line-zero')).toBeTruthy();
    expect(screen.getByTestId('usage-chart-empty').textContent).toBe('No usage in this range');
    // Heatmap: every day grey, legend, zero streaks; 7d shows the last 12 weeks only.
    const heat = screen.getByTestId('usage-heatmap');
    const cells = () => heat.querySelectorAll('[data-testid^="usage-day-"]');
    expect(cells().length).toBeLessThanOrEqual(12 * 7);
    expect(cells().length).toBeGreaterThan(11 * 7);
    expect([...cells()].every((c) => c.getAttribute('data-level') === '0')).toBe(true);
    expect(screen.getByTestId(`usage-day-${days.at(-1)!.date}`)).toBeTruthy();
    // 1y: the whole year with month labels.
    await act(async () => { fireEvent.click(screen.getByTestId('usage-range-1y')); });
    expect(cells()).toHaveLength(365);
    expect(heat.querySelector('.usage-heatmap-months')!.children.length).toBeGreaterThanOrEqual(12);
    expect(heat.textContent).toContain('Fewer');
    expect(heat.textContent).toContain('More');
    expect(screen.getByTestId('usage-longest').textContent).toBe('0 days');
    expect(screen.getByTestId('usage-current').textContent).toBe('0 days');
    // Order: tiles, heatmap, chart, table, footer.
    const order = ['usage-stats', 'usage-heatmap', 'usage-chart', 'usage-events', 'usage-footer'].map((id) => screen.getByTestId(id));
    for (let i = 1; i < order.length; i++) expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Events: header plus one muted row.
    expect(screen.getByTestId('usage-events').querySelectorAll('th')).toHaveLength(7);
    expect(screen.getByTestId('usage-no-events').textContent).toBe('No runs yet');
    // Footer: note and View usage buttons.
    const footer = screen.getByTestId('usage-footer');
    expect(footer.textContent).toContain('Only usage through Labeo is counted.');
    fireEvent.click(screen.getByTestId('usage-claude-code'));
    fireEvent.click(screen.getByTestId('usage-cursor-cli'));
    await waitFor(() => expect(api.calls.filter((c) => c.channel === 'agents:open-usage').map((c) => c.req)).toEqual([{ agentId: 'claude-code' }, { agentId: 'cursor-cli' }]));
    expect(document.body.textContent).not.toMatch(/@/);
  });
});

describe('overview helpers', () => {
  it('heat levels, percent change, page list, group sort', () => {
    expect([0, 1, 25, 26, 50, 75, 100].map((n) => heatLevel(n, 100))).toEqual([0, 1, 1, 2, 2, 3, 4]);
    expect(percentChange(150, 100)).toBe(50);
    expect(percentChange(1, null)).toBeNull();
    expect(percentChange(null, 1)).toBeNull();
    expect(percentChange(1, 0)).toBeNull();
    expect(pageList(1, 1)).toEqual([1]);
    // Heatmap trim: whole weeks from the end, Monday-aligned; 1y and all keep everything.
    const year = Array.from({ length: 365 }, (_, k) => ({ date: String(k), tokens: 0, runs: 0, costUsd: null }));
    expect(heatmapDays(year, '7d')).toHaveLength(365 - 41 * 7);
    expect(heatmapDays(year, '7d')[0]!.date).toBe(String(41 * 7));
    expect(heatmapDays(year, '1m')).toEqual(heatmapDays(year, '7d'));
    expect(heatmapDays(year, '6m').length).toBeGreaterThan(26 * 7);
    expect(heatmapDays(year, '1y')).toBe(year);
    expect(heatmapDays(year, 'all')).toBe(year);
    expect(heatmapDays(year.slice(0, 20), '7d')).toHaveLength(20);
    // Chart gridlines: round steps, 2-4 lines covering the max.
    expect(chartTicks(9000)).toEqual([2500, 5000, 7500, 10000]);
    expect(chartTicks(1000)).toEqual([250, 500, 750, 1000]);
    for (const m of [7, 99, 1234, 87_654, 3_210_000]) { const t = chartTicks(m); expect(t.length).toBeGreaterThanOrEqual(2); expect(t.length).toBeLessThanOrEqual(4); expect(t.at(-1)!).toBeGreaterThanOrEqual(m); }
    // Monotone curve: passes through every point, and never overshoots (no dip below the baseline between equal points).
    expect(monotonePath([])).toBe('');
    expect(monotonePath([[0, 5]])).toBe('M0,5');
    const d = monotonePath([[0, 180], [10, 180], [20, 20], [30, 180]]);
    expect(d.startsWith('M0,180')).toBe(true);
    expect(d).toContain(',20,20C');
    const ys = [...d.matchAll(/-?[\d.]+,(-?[\d.]+)/g)].map((x) => Number(x[1]));
    expect(Math.max(...ys)).toBeLessThanOrEqual(180);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(20);
    expect(pageList(1, 21)).toEqual([1, 2, null, 21]);
    expect(pageList(10, 21)).toEqual([1, null, 9, 10, 11, null, 21]);
    const g = (id: string, tokens: number, costUsd: number | null) => ({ id, title: id, exists: true, tokens, costUsd, runs: 1, lastUsed: '' });
    expect(sortGroups([g('a', 1, null), g('b', 3, 1)], 'costUsd', true).map((r) => r.id)).toEqual(['b', 'a']);
    expect(sortGroups([g('b', 1, null), g('a', 3, 1)], 'title', false).map((r) => r.id)).toEqual(['a', 'b']);
  });
});
