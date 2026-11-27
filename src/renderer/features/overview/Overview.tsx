// Overview page: Labeo-tracked usage only (counts, models, chats). The numbers come from main (`usage:summary`);
// nothing here reaches a vendor, and no account detail is shown.
import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown, ArrowUp, ChevronLeft, ChevronRight, CreditCard, ExternalLink, Hash, LineChart, Play, Search, type LucideIcon,
} from 'lucide-react';
import type { AgentView } from '../../../core/types/task-view';
import type { UsageDay, UsageGroupRow, UsageRange, UsageSeriesDay, UsageSummary, UsageTotals } from '../../../core/types/usage';
import { t, type CopyKey } from '../../../shared/copy/catalogue';
import { usagePageFor } from '../../../shared/usage-links';
import { Button } from '../../design-system/Button';
import { AgentMark, Icon } from '../../design-system/icons';
import { useLocale } from '../labeo/hooks';
import { call } from '../../api';

type Tr = (k: CopyKey, p?: Record<string, string>) => string;

const RANGES: readonly [UsageRange, CopyKey][] = [
  ['7d', 'usageView.range7d'], ['1m', 'usageView.range1m'], ['6m', 'usageView.range6m'], ['1y', 'usageView.range1y'], ['all', 'usageView.rangeAll'],
];

const pad = (n: number) => String(n).padStart(2, '0');
/** `YYYY-MM-DD HH:mm`, local. */
export const formatWhen = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dateOf = (k: string) => { const [y, m, d] = k.split('-').map(Number) as [number, number, number]; return new Date(y, m - 1, d); };

/** Heat level 0..4 of a day against the busiest day shown. */
export function heatLevel(tokens: number, max: number): number {
  if (tokens <= 0 || max <= 0) return 0;
  return Math.max(1, Math.min(4, Math.ceil((tokens / max) * 4)));
}

/** Percent change against the previous period; null when there is nothing to compare with. */
export function percentChange(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

/** Page numbers to show: first, last, current ± 1, with null for a gap. */
export function pageList(page: number, pages: number): (number | null)[] {
  const keep = new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
  const out: (number | null)[] = [];
  let prev = 0;
  for (const n of [...keep].sort((a, b) => a - b)) { if (n - prev > 1) out.push(null); out.push(n); prev = n; }
  return out;
}

function useFormat(locale: string) {
  return useMemo(() => {
    const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 });
    const full = new Intl.NumberFormat(locale);
    const usd = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const day = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' });
    const monthShort = new Intl.DateTimeFormat(locale, { month: 'short' });
    return {
      compact: (n: number) => compact.format(n),
      full: (n: number) => full.format(n),
      cost: (n: number | null) => (n === null ? '—' : usd.format(n)),
      day: (k: string) => day.format(dateOf(k)),
      monthShort: (k: string) => monthShort.format(dateOf(k)),
    };
  }, [locale]);
}
type Fmt = ReturnType<typeof useFormat>;

/** Claude Code in its brand orange, Cursor (and others) in the accent green. */
const agentColor = (a: AgentView | undefined) => (a?.mark === 'claude' ? 'var(--usage-claude)' : 'var(--accent-solid)');

function StatTile({ icon: I, label, value, title, change, goodWhenDown, testId, L }: {
  icon: LucideIcon; label: string; value: string; title?: string; change: number | null; goodWhenDown?: boolean; testId: string; L: Tr;
}) {
  const tone = change === null ? 'none' : goodWhenDown && change < 0 ? 'good' : 'plain';
  const text = change === null ? null : `${Math.abs(change).toFixed(0)}%`;
  return (
    <div className="ov-tile" data-testid={testId}>
      <p className="ov-tile-label"><I size={14} aria-hidden="true" />{label}</p>
      <p className="ov-tile-row">
        <span className="ov-tile-value" data-testid={`${testId}-value`} {...(title ? { title } : {})}>{value}</span>
        <span className={`ov-change ov-change-${tone}`} data-testid={`${testId}-change`} title={change === null ? L('usageView.noPrevious') : L('usageView.change', { change: `${change >= 0 ? '+' : '−'}${text}` })}>
          {change === null ? '—' : <>{change >= 0 ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />}{text}</>}
        </span>
      </p>
    </div>
  );
}

function Stats({ totals, previous, fmt, L }: { totals: UsageTotals; previous: UsageTotals | null; fmt: Fmt; L: Tr }) {
  const avg = totals.runs > 0 ? Math.round(totals.tokens / totals.runs) : 0;
  const prevAvg = previous && previous.runs > 0 ? previous.tokens / previous.runs : null;
  return (
    <div className="ov-stats" data-testid="usage-stats">
      <StatTile icon={Hash} label={L('usageView.totalTokens')} value={fmt.compact(totals.tokens)} title={fmt.full(totals.tokens)} change={percentChange(totals.tokens, previous?.tokens ?? null)} testId="usage-total" L={L} />
      <StatTile icon={CreditCard} label={L('usageView.totalCost')} value={fmt.cost(totals.costUsd)} change={percentChange(totals.costUsd, previous?.costUsd ?? null)} goodWhenDown testId="usage-cost" L={L} />
      <StatTile icon={Play} label={L('usageView.runs')} value={fmt.full(totals.runs)} change={percentChange(totals.runs, previous?.runs ?? null)} testId="usage-runs" L={L} />
      <StatTile icon={LineChart} label={L('usageView.avgRun')} value={fmt.compact(avg)} title={fmt.full(avg)} change={totals.runs > 0 ? percentChange(avg, prevAvg) : null} testId="usage-avg" L={L} />
    </div>
  );
}

function Pagination({ page, pages, onPage, L }: { page: number; pages: number; onPage: (n: number) => void; L: Tr }) {
  if (pages <= 1) return null;
  return (
    <nav className="ov-pages" aria-label={L('usageView.pagination')} data-testid="usage-pages">
      <Button variant="ghost" size="icon" icon={ChevronLeft} disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label={L('usageView.prevPage')} data-testid="usage-page-prev" />
      {pageList(page, pages).map((n, i) => (n === null
        ? <span key={`gap${i}`} className="ov-page-gap" aria-hidden="true">…</span>
        : <button key={n} type="button" className={`ov-page${n === page ? ' on' : ''}`} aria-current={n === page ? 'page' : undefined} aria-label={L('usageView.page', { n: String(n) })} onClick={() => onPage(n)} data-testid={`usage-page-${n}`}>{n}</button>))}
      <Button variant="ghost" size="icon" icon={ChevronRight} disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label={L('usageView.nextPage')} data-testid="usage-page-next" />
    </nav>
  );
}

function ChatLink({ id, title, exists, onOpenChat, L }: { id: string; title: string; exists: boolean; onOpenChat: (id: string) => void; L: Tr }) {
  return exists
    ? <button type="button" className="ov-link" onClick={() => onOpenChat(id)} title={title} aria-label={L('usageView.openChat', { title })}>{title}</button>
    : <span className="muted ov-trunc" title={title}>{L('usageView.deletedChat', { title })}</span>;
}

type SortKey = 'title' | 'tokens' | 'costUsd' | 'runs' | 'lastUsed';

export function sortGroups(rows: readonly UsageGroupRow[], key: SortKey, desc: boolean): UsageGroupRow[] {
  const v = (r: UsageGroupRow) => (key === 'costUsd' ? r.costUsd ?? -1 : r[key]);
  return [...rows].sort((a, b) => { const x = v(a); const y = v(b); const c = x < y ? -1 : x > y ? 1 : 0; return desc ? -c : c; });
}

function GroupTable({ rows, kind, fmt, onOpenChat, L }: { rows: readonly UsageGroupRow[]; kind: 'chats' | 'projects'; fmt: Fmt; onOpenChat: (id: string) => void; L: Tr }) {
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'tokens', desc: true });
  const cols: [SortKey, CopyKey, boolean][] = [
    ['title', kind === 'chats' ? 'usageView.chat' : 'usageView.project', false], ['tokens', 'usageView.tokens', true], ['costUsd', 'usageView.cost', true],
    ['runs', 'usageView.runs', true], ['lastUsed', 'usageView.lastUsed', true],
  ];
  const sorted = sortGroups(rows, sort.key, sort.desc);
  return (
    <table className="ov-table" data-testid={`usage-group-${kind}`}>
      <thead>
        <tr>
          {cols.map(([key, label, num]) => (
            <th key={key} scope="col" className={num ? 'num' : ''} aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
              <button type="button" className="ov-sort" onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key !== 'title' }))} aria-label={L('usageView.sortBy', { column: L(label) })} data-testid={`usage-sort-${key}`}>
                {L(label)}{sort.key === key ? (sort.desc ? <ArrowDown size={12} aria-hidden="true" /> : <ArrowUp size={12} aria-hidden="true" />) : null}
              </button>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sorted.map((r) => (
          <tr key={r.id || '-'} data-testid={`usage-${kind}-row`}>
            <td className="ov-title-cell">
              {kind === 'chats'
                ? <ChatLink id={r.id} title={r.title} exists={r.exists} onOpenChat={onOpenChat} L={L} />
                : <span className={r.exists ? 'ov-trunc' : 'muted ov-trunc'}>{r.exists ? r.title || r.id : L('usageView.noProject')}</span>}
            </td>
            <td className="num" title={fmt.full(r.tokens)}>{fmt.compact(r.tokens)}</td>
            <td className="num">{fmt.cost(r.costUsd)}</td>
            <td className="num">{fmt.full(r.runs)}</td>
            <td className="num">{formatWhen(r.lastUsed)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Tokens per day, one SVG line per agent. */
function Chart({ series, agents, fmt, L }: { series: readonly UsageSeriesDay[]; agents: readonly AgentView[]; fmt: Fmt; L: Tr }) {
  const [hover, setHover] = useState<number | null>(null);
  const ids = agents.map((a) => a.id as string);
  for (const d of series) for (const id of Object.keys(d.byAgent)) if (!ids.includes(id)) ids.push(id);
  const shown = ids.filter((id) => series.some((d) => (d.byAgent[id] ?? 0) > 0));
  const max = Math.max(1, ...series.flatMap((d) => Object.values(d.byAgent)));
  const W = 800; const H = 180; const n = series.length;
  const x = (i: number) => (n <= 1 ? W / 2 : (i / (n - 1)) * W);
  const y = (v: number) => H - (v / max) * (H - 8);
  const agentOf = (id: string) => agents.find((a) => a.id === id);
  const point = hover === null ? null : series[hover];
  return (
    <section className="ov-panel" data-testid="usage-chart">
      <div className="ov-panel-head">
        <h2 className="ov-panel-title">{L('usageView.chart')}</h2>
        <ul className="ov-legend">
          {shown.map((id) => <li key={id}><span className="ov-swatch" style={{ background: agentColor(agentOf(id)) }} />{agentOf(id)?.displayName ?? id}</li>)}
        </ul>
      </div>
      <div className="ov-chart" onMouseLeave={() => setHover(null)}>
        <span className="ov-chart-max" aria-hidden="true">{fmt.compact(max)}</span>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={L('usageView.chartLabel')}>
          {[0.25, 0.5, 0.75, 1].map((f) => <line key={f} x1={0} x2={W} y1={y(max * f)} y2={y(max * f)} className="ov-grid" vectorEffect="non-scaling-stroke" />)}
          <line x1={0} x2={W} y1={H} y2={H} className="ov-axis" vectorEffect="non-scaling-stroke" />
          {shown.map((id) => (
            <polyline key={id} data-testid={`usage-line-${id}`} fill="none" stroke={agentColor(agentOf(id))} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round"
              points={series.map((d, i) => `${x(i)},${y(d.byAgent[id] ?? 0)}`).join(' ')} />
          ))}
          {shown.length === 0 ? <line data-testid="usage-line-zero" x1={0} x2={W} y1={H - 1} y2={H - 1} stroke="var(--accent-solid)" strokeWidth={2} vectorEffect="non-scaling-stroke" /> : null}
          {hover !== null ? <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} className="ov-cursor" vectorEffect="non-scaling-stroke" /> : null}
          {series.map((d, i) => (
            <rect key={d.date} x={n <= 1 ? 0 : x(i) - W / (n - 1) / 2} width={n <= 1 ? W : W / (n - 1)} y={0} height={H} fill="transparent"
              onMouseEnter={() => setHover(i)} data-testid={`usage-chart-day-${d.date}`} />
          ))}
        </svg>
        {shown.length === 0 ? <span className="ov-chart-empty muted small" data-testid="usage-chart-empty">{L('usageView.chartEmpty')}</span> : null}
        {point && hover !== null && shown.length > 0 ? (
          <div className="ov-chart-tip" role="tooltip" data-testid="usage-chart-tip" style={{ left: `${(x(hover) / W) * 100}%` }}>
            <strong>{fmt.day(point.date)}</strong>
            {shown.map((id) => <span key={id}><span className="ov-swatch" style={{ background: agentColor(agentOf(id)) }} />{agentOf(id)?.displayName ?? id}: {fmt.full(point.byAgent[id] ?? 0)}</span>)}
          </div>
        ) : null}
        <div className="ov-chart-axis" aria-hidden="true">
          <span>{series[0] ? fmt.day(series[0].date) : ''}</span>
          <span>{series.at(-1) ? fmt.day(series.at(-1)!.date) : ''}</span>
        </div>
      </div>
    </section>
  );
}

function Heatmap({ days, stats, fmt, L }: { days: readonly UsageDay[]; stats: UsageSummary['stats']; fmt: Fmt; L: Tr }) {
  const [hover, setHover] = useState<{ day: UsageDay; x: number; y: number } | null>(null);
  const max = days.reduce((m, d) => Math.max(m, d.tokens), 0);
  const weeks = Math.ceil(days.length / 7);
  const months: { col: number; label: string }[] = [];
  for (let w = 0; w < weeks; w++) {
    const first = days[w * 7];
    if (!first) continue;
    const prev = w > 0 ? days[(w - 1) * 7] : undefined;
    if (!prev || prev.date.slice(0, 7) !== first.date.slice(0, 7)) months.push({ col: w, label: fmt.monthShort(first.date) });
  }
  const tip = (d: UsageDay) => (d.runs === 0
    ? L('usageView.dayTipNone', { date: fmt.day(d.date) })
    : L(d.costUsd === null ? 'usageView.dayTip' : 'usageView.dayTipCost', { date: fmt.day(d.date), tokens: fmt.full(d.tokens), runs: String(d.runs), cost: fmt.cost(d.costUsd) }));
  const n = (k: number) => (k === 1 ? L('usageView.dayOne') : L('usageView.days', { n: String(k) }));
  return (
    <section className="ov-panel usage-heatmap" data-testid="usage-heatmap">
      <div className="usage-heatmap-grid" style={{ ['--weeks' as string]: String(weeks) }} role="img" aria-label={L('usageView.heatmap')} onMouseLeave={() => setHover(null)}>
        <span aria-hidden="true" />
        <div className="usage-heatmap-months" aria-hidden="true">
          {months.map((m) => <span key={m.col} style={{ gridColumn: m.col + 1 }}>{m.label}</span>)}
        </div>
        <div className="usage-heatmap-weekdays" aria-hidden="true">
          <span style={{ gridRow: 1 }}>{L('usageView.mon')}</span>
          <span style={{ gridRow: 3 }}>{L('usageView.wed')}</span>
          <span style={{ gridRow: 5 }}>{L('usageView.fri')}</span>
        </div>
        <div className="usage-heatmap-cells">
          {days.map((d) => (
            <span key={d.date} className={`usage-cell lvl-${heatLevel(d.tokens, max)}`} data-testid={`usage-day-${d.date}`} data-level={heatLevel(d.tokens, max)} title={tip(d)}
              onMouseEnter={(e) => { const el = e.currentTarget; setHover({ day: d, x: el.offsetLeft + el.offsetWidth / 2, y: el.offsetTop }); }} />
          ))}
          {hover ? <div className="usage-tip" role="tooltip" data-testid="usage-tip" style={{ left: hover.x, top: hover.y }}>{tip(hover.day)}</div> : null}
        </div>
      </div>
      <div className="ov-heat-foot">
        <dl className="ov-heat-stats">
          <div><dt>{L('usageView.mostActiveDay')}</dt><dd>{stats.mostActiveDay ? fmt.day(stats.mostActiveDay.date) : '—'}</dd></div>
          <div><dt>{L('usageView.longestStreak')}</dt><dd data-testid="usage-longest">{n(stats.longestStreak)}</dd></div>
          <div><dt>{L('usageView.currentStreak')}</dt><dd data-testid="usage-current">{n(stats.currentStreak)}</dd></div>
        </dl>
        <div className="usage-legend" aria-hidden="true">
          <span>{L('usageView.fewer')}</span>
          {[0, 1, 2, 3, 4].map((l) => <span key={l} className={`usage-cell lvl-${l}`} />)}
          <span>{L('usageView.more')}</span>
        </div>
      </div>
    </section>
  );
}

function VendorLinks({ agents, L }: { agents: readonly AgentView[]; L: Tr }) {
  const [failed, setFailed] = useState(false);
  const linked = agents.filter((a) => usagePageFor(a.id) !== null);
  if (linked.length === 0) return null;
  return (
    <div className="row wrap ov-vendor-links" data-testid="usage-vendor-links">
      {linked.map((a) => (
        <Button key={a.id} variant="secondary" size="sm" icon={ExternalLink} data-testid={`usage-${a.id}`}
          onClick={() => { setFailed(false); void call('agents:open-usage', { agentId: a.id }).then((ok) => { if (!ok) setFailed(true); }, () => setFailed(true)); }}>
          {L('usageView.viewAgentUsage', { agent: a.displayName })}
        </Button>
      ))}
      {failed ? <span className="muted small" role="alert">{t('settings.usageOpenFailed')}</span> : null}
    </div>
  );
}

export function Overview({ agents, onOpenChat, embedded = false, sidebarCollapsed = false, onExpandSidebar = () => {} }: {
  agents: readonly AgentView[] | null; onOpenChat: (chatId: string) => void;
  /** Inside the Settings pane: no page chrome, the pane's width and padding. */
  embedded?: boolean; sidebarCollapsed?: boolean; onExpandSidebar?: () => void;
}) {
  const locale = useLocale();
  const L: Tr = (k, p = {}) => t(k, p, locale);
  const fmt = useFormat(locale);
  const list = agents ?? [];
  const [range, setRange] = useState<UsageRange>('7d');
  const [agentId, setAgentId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'events' | 'chats'>('events');
  const [groupBy, setGroupBy] = useState<'chats' | 'projects'>('chats');
  const [data, setData] = useState<UsageSummary | null>(null);
  const [failed, setFailed] = useState(false);

  // Typing settles for a moment before it queries.
  useEffect(() => {
    const next = search.trim();
    if (next === query) return undefined;
    const id = setTimeout(() => { setQuery(next); setPage(1); }, 150);
    return () => clearTimeout(id);
  }, [search, query]);

  useEffect(() => {
    let live = true;
    setFailed(false);
    call('usage:summary', { range, agentId, page, ...(query ? { search: query } : {}) }).then((s) => { if (live) setData(s); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [range, agentId, page, query]);

  const agentOf = (id: string) => list.find((a) => a.id === id);
  const pick = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(1); };

  let body;
  if (failed) body = <p className="muted small" role="alert">{L('usageView.loadFailed')}</p>;
  else if (data === null) body = <p className="muted small">{t('common.loading')}</p>;
  else {
    const pages = Math.max(1, Math.ceil(data.events.total / data.events.pageSize));
    body = (
      <>
        <Stats totals={data.totals} previous={data.previous} fmt={fmt} L={L} />
        <Heatmap days={data.days} stats={data.stats} fmt={fmt} L={L} />
        <Chart series={data.series} agents={list} fmt={fmt} L={L} />
        <section className="ov-panel ov-table-panel">
          <div className="ov-panel-head">
            <span className="segmented" role="tablist" aria-label={L('usageView.tabsLabel')}>
              <button type="button" role="tab" aria-selected={tab === 'events'} className={tab === 'events' ? 'on' : ''} onClick={() => setTab('events')} data-testid="usage-tab-events">{L('usageView.events')}</button>
              <button type="button" role="tab" aria-selected={tab === 'chats'} className={tab === 'chats' ? 'on' : ''} onClick={() => setTab('chats')} data-testid="usage-tab-chats">{L('usageView.byChat')}</button>
            </span>
            {tab === 'events' ? (
              <label className="ov-search">
                <Search size={14} aria-hidden="true" />
                <input type="search" placeholder={L('usageView.search')} aria-label={L('usageView.search')} value={search} onChange={(e) => setSearch(e.target.value)} data-testid="usage-search" />
              </label>
            ) : (
              <span className="segmented" role="radiogroup">
                {(['chats', 'projects'] as const).map((g) => (
                  <button key={g} type="button" role="radio" aria-checked={groupBy === g} className={groupBy === g ? 'on' : ''} onClick={() => setGroupBy(g)} data-testid={`usage-group-by-${g}`}>{L(`usageView.${g}`)}</button>
                ))}
              </span>
            )}
          </div>
          {tab === 'events' ? (
            (
              <>
                <table className="ov-table" data-testid="usage-events">
                  <thead>
                    <tr>
                      <th scope="col">{L('usageView.agent')}</th>
                      <th scope="col">{L('usageView.model')}</th>
                      <th scope="col">{L('usageView.date')}</th>
                      <th scope="col">{L('usageView.mode')}</th>
                      <th scope="col" className="num">{L('usageView.tokens')}</th>
                      <th scope="col" className="num">{L('usageView.cost')}</th>
                      <th scope="col">{L('usageView.chat')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.events.rows.length === 0 ? (
                      <tr data-testid="usage-no-events"><td colSpan={7} className="muted small ov-empty-row">{L(query ? 'usageView.noMatch' : data.empty ? 'usageView.noRuns' : 'usageView.noRange')}</td></tr>
                    ) : null}
                    {data.events.rows.map((e) => {
                      const a = agentOf(e.agentId);
                      return (
                        <tr key={e.id} data-testid="usage-event">
                          <td><span className="ov-agent"><AgentMark mark={a?.mark ?? 'generic'} size={14} />{a?.displayName ?? e.agentId}</span></td>
                          <td className="ov-trunc ov-model" title={e.model}>{e.model}</td>
                          <td className="ov-nowrap">{formatWhen(e.at)}</td>
                          <td>{e.mode === 'auto-edit' ? L('usageView.modeAuto') : e.mode === 'ask' ? L('usageView.modeAsk') : L('usageView.unknown')}</td>
                          <td className="num" title={fmt.full(e.tokens)}>{fmt.compact(e.tokens)}</td>
                          <td className="num">{fmt.cost(e.costUsd)}</td>
                          <td className="ov-title-cell"><ChatLink id={e.chatId} title={e.chatTitle} exists={e.chatExists} onOpenChat={onOpenChat} L={L} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <Pagination page={data.events.page} pages={pages} onPage={setPage} L={L} />
              </>
            )
          ) : (data.chats.length === 0 ? <p className="muted small ov-pad">{L('usageView.noRange')}</p>
            : <GroupTable key={groupBy} rows={groupBy === 'chats' ? data.chats : data.projects} kind={groupBy} fmt={fmt} onOpenChat={onOpenChat} L={L} />)}
        </section>
        <footer className="ov-footer" data-testid="usage-footer">
          <p className="muted small">{L('usageView.note')}</p>
          <VendorLinks agents={list} L={L} />
        </footer>
      </>
    );
  }

  const content = (
    <div className={`ov-column${embedded ? ' ov-embedded' : ''}`} data-testid="overview">
      <div className="ov-head">
        <h1 className={embedded ? 'settings-pane-title ov-title' : 'ov-title'}>{L('usageView.title')}</h1>
        <div className="ov-filters">
          <span className="segmented" role="radiogroup" aria-label={L('usageView.rangeLabel')}>
            {RANGES.map(([r, key]) => (
              <button key={r} type="button" role="radio" aria-checked={range === r} className={range === r ? 'on' : ''} onClick={() => pick(setRange)(r)} data-testid={`usage-range-${r}`}>{L(key)}</button>
            ))}
          </span>
          <span className="segmented" role="radiogroup" aria-label={L('usageView.agentLabel')}>
            <button type="button" role="radio" aria-checked={agentId === null} className={agentId === null ? 'on' : ''} onClick={() => pick(setAgentId)(null)} data-testid="usage-agent-all">{L('usageView.allAgents')}</button>
            {list.map((a) => (
              <button key={a.id} type="button" role="radio" aria-checked={agentId === a.id} className={agentId === a.id ? 'on' : ''} onClick={() => pick(setAgentId)(a.id)} data-testid={`usage-agent-${a.id}`}>{a.displayName}</button>
            ))}
          </span>
        </div>
      </div>
      {body}
    </div>
  );
  if (embedded) return content;
  return (
    <section className="page" data-testid="overview-page">
      <header className="topbar">
        {sidebarCollapsed ? <Button variant="ghost" size="icon" onClick={onExpandSidebar} aria-label={t('ws.expand')} data-testid="sidebar-expand"><Icon name="sidebar" /></Button> : null}
        <span className="grow" />
      </header>
      <div className="page-body">{content}</div>
    </section>
  );
}
