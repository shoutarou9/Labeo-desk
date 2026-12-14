// Overview page: Labeo-tracked usage only (counts, models, chats). The numbers come from main (`usage:summary`);
// nothing here reaches a vendor, and no account detail is shown.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import {
  ArrowDown, ArrowUp, Calendar, ChartLine, ChevronDown, ChevronLeft, ChevronRight, Cpu, CreditCard, ExternalLink, Folder, Hash, List, MessageSquare, Search, type LucideIcon,
} from 'lucide-react';
import type { AgentView } from '../../../core/types/task-view';
import type { UsageDay, UsageGroupRow, UsageLeader, UsageRange, UsageSeriesDay, UsageSummary, UsageTotals } from '../../../core/types/usage';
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

const TICKS = 42;

/** Share of the series held by the agent with the most tokens. 0 when the series is empty. View only: sums the series the page already has. */
export function topAgentShare(series: readonly UsageSeriesDay[]): number {
  const byAgent = new Map<string, number>();
  let total = 0;
  for (const day of series) {
    for (const [id, n] of Object.entries(day.byAgent)) {
      if (n <= 0) continue;
      byAgent.set(id, (byAgent.get(id) ?? 0) + n);
      total += n;
    }
  }
  if (total <= 0) return 0;
  let max = 0;
  for (const n of byAgent.values()) if (n > max) max = n;
  return max / total;
}

/** Thin ticks filled in the accent up to `share`, the rest left dark. */
function TokenTicks({ share }: { share: number }) {
  const filled = share <= 0 ? 0 : Math.min(TICKS, Math.max(1, Math.round(share * TICKS)));
  return (
    <div className="ov-ticks" data-testid="usage-token-ticks" aria-hidden="true">
      {Array.from({ length: TICKS }, (_, i) => <span key={i} className={i < filled ? 'on' : ''} />)}
    </div>
  );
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

function StatTile({ icon: I, label, value, title, change, detail, truncate, testId, L, visual }: {
  icon: LucideIcon; label: string; value: string; title?: string; change: number | null; detail?: string | null; truncate?: boolean; testId: string; L: Tr; visual?: ReactNode;
}) {
  const text = change === null ? '' : `${Math.abs(change).toFixed(0)}%`;
  const dir = change === null ? null : change > 0 ? 'up' : change < 0 ? 'down' : 'flat';
  return (
    <div className="ov-tile" data-testid={testId}>
      <p className={`ov-tile-value${truncate ? ' ov-tile-name' : ''}`} data-testid={`${testId}-value`} {...(title ? { title } : {})}>{value}</p>
      {/* A change only when there is a real previous period to compare with. Up is mint, down is muted red. */}
      {change === null ? null : (
        <p className={`ov-change ov-change-${dir}`} data-testid={`${testId}-change`} title={L('usageView.change', { change: `${change >= 0 ? '+' : '−'}${text}` })}>
          {dir === 'up' ? <ArrowUp size={12} aria-hidden="true" /> : dir === 'down' ? <ArrowDown size={12} aria-hidden="true" /> : null}{text}
        </p>
      )}
      {detail ? <p className="ov-tile-detail" data-testid={`${testId}-share`}>{detail}</p> : null}
      {visual ?? null}
      <p className="ov-tile-label"><span className="ov-tile-glyph" aria-hidden="true"><I size={12} /></span>{label}</p>
    </div>
  );
}

function leaderName(kind: 'model' | 'project', leader: UsageLeader, L: Tr): string {
  if (kind === 'model') return !leader.name || leader.name === 'default' ? L('usageView.modelDefault') : leader.name;
  return leader.name ? leader.name : L('usageView.noProject');
}

function LeaderTile({ icon, label, leader, kind, testId, L }: {
  icon: LucideIcon; label: string; leader: UsageLeader | null; kind: 'model' | 'project'; testId: string; L: Tr;
}) {
  const name = leader == null ? L('usageView.unknown') : leaderName(kind, leader, L);
  return (
    <StatTile
      icon={icon} label={label} value={name} {...(leader == null ? {} : { title: name })} truncate={leader != null}
      change={null} detail={leader == null ? null : `${leader.share}% ${L('usageView.ofTokens')}`} testId={testId} L={L}
    />
  );
}

function Stats({ totals, previous, series, topModel, topProject, fmt, L }: {
  totals: UsageTotals; previous: UsageTotals | null; series: readonly UsageSeriesDay[];
  topModel: UsageLeader | null; topProject: UsageLeader | null; fmt: Fmt; L: Tr;
}) {
  return (
    <div className="ov-stats" data-testid="usage-stats">
      <StatTile icon={Hash} label={L('usageView.totalTokens')} value={fmt.compact(totals.tokens)} title={fmt.full(totals.tokens)} change={percentChange(totals.tokens, previous?.tokens ?? null)} testId="usage-total" L={L} visual={<TokenTicks share={topAgentShare(series)} />} />
      <StatTile icon={CreditCard} label={L('usageView.totalCost')} value={fmt.cost(totals.costUsd)} change={percentChange(totals.costUsd, previous?.costUsd ?? null)} testId="usage-cost" L={L} />
      <LeaderTile icon={Cpu} label={L('usageView.topModel')} leader={topModel} kind="model" testId="usage-top-model" L={L} />
      <LeaderTile icon={Folder} label={L('usageView.topProject')} leader={topProject} kind="project" testId="usage-top-project" L={L} />
    </div>
  );
}

/** Claude Code in its brand orange, Cursor (and others) in the accent green. */
const agentColor = (a: AgentView | undefined) => (a?.mark === 'claude' ? 'var(--usage-claude)' : 'var(--accent-solid)');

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
            <th key={key} scope="col" className={num ? 'num' : 'ov-title-col'} aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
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

/** SVG path through the points with monotone cubic interpolation (Fritsch–Butland): smooth, and never overshoots a point, so it never dips below zero. */
export function monotonePath(pts: readonly (readonly [number, number])[]): string {
  const n = pts.length;
  if (n === 0) return '';
  const f = (v: number) => Number(v.toFixed(2));
  if (n === 1) return `M${f(pts[0]![0])},${f(pts[0]![1])}`;
  const dx: number[] = []; const s: number[] = [];
  for (let i = 0; i < n - 1; i++) { dx.push(pts[i + 1]![0] - pts[i]![0]); s.push(dx[i]! === 0 ? 0 : (pts[i + 1]![1] - pts[i]![1]) / dx[i]!); }
  const m: number[] = [s[0]!];
  for (let i = 1; i < n - 1; i++) {
    const a = s[i - 1]!; const b = s[i]!;
    if (a * b <= 0) { m.push(0); continue; }
    const w1 = 2 * dx[i]! + dx[i - 1]!; const w2 = dx[i]! + 2 * dx[i - 1]!;
    m.push((w1 + w2) / (w1 / a + w2 / b));
  }
  m.push(s[n - 2]!);
  let d = `M${f(pts[0]![0])},${f(pts[0]![1])}`;
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = pts[i]!; const [x1, y1] = pts[i + 1]!; const h = dx[i]! / 3;
    d += `C${f(x0 + h)},${f(y0 + m[i]! * h)},${f(x1 - h)},${f(y1 - m[i + 1]! * h)},${f(x1)},${f(y1)}`;
  }
  return d;
}

/** Gridline values: a round step (1, 2, 2.5, 5 × 10ⁿ) giving 2–4 lines up to just above the max. */
export function chartTicks(max: number): number[] {
  const raw = Math.max(1, max / 4);
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((c) => c * p >= raw) ?? 10) * p;
  const count = Math.max(1, Math.ceil(max / step));
  return Array.from({ length: count }, (_, k) => step * (k + 1));
}

/** Tokens per day, one smooth line per agent; agents with no tokens in the range are left out. */
function Chart({ series, agents, fmt, L }: { series: readonly UsageSeriesDay[]; agents: readonly AgentView[]; fmt: Fmt; L: Tr }) {
  const [hover, setHover] = useState<number | null>(null);
  const gid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const ids = agents.map((a) => a.id as string);
  for (const d of series) for (const id of Object.keys(d.byAgent)) if (!ids.includes(id)) ids.push(id);
  const shown = ids.filter((id) => series.some((d) => (d.byAgent[id] ?? 0) > 0));
  const peak = Math.max(0, ...series.flatMap((d) => shown.map((id) => d.byAgent[id] ?? 0)));
  const ticks = shown.length > 0 ? chartTicks(peak) : [];
  const top = ticks.at(-1) ?? 1;
  const W = 800; const H = 180; const n = series.length;
  const x = (i: number) => (n <= 1 ? W / 2 : (i / (n - 1)) * W);
  const y = (v: number) => H - (v / top) * (H - 4);
  const agentOf = (id: string) => agents.find((a) => a.id === id);
  const point = hover === null ? null : series[hover];
  const tipX = hover === null ? 0 : x(hover) / W;
  return (
    <section className="ov-panel" data-testid="usage-chart">
      <div className="ov-panel-head">
        <h2 className="ov-panel-title"><ChartLine size={15} aria-hidden="true" />{L('usageView.chart')}</h2>
        <ul className="ov-legend">
          {shown.map((id) => <li key={id}><span className="ov-swatch" style={{ background: agentColor(agentOf(id)) }} />{agentOf(id)?.displayName ?? id}</li>)}
        </ul>
      </div>
      <div className="ov-chart">
        <div className="ov-chart-yaxis" aria-hidden="true">
          {ticks.map((v) => <span key={v} style={{ top: `${(y(v) / H) * 100}%` }}>{fmt.compact(v)}</span>)}
          {shown.length > 0 ? <span style={{ top: '100%' }}>{fmt.compact(0)}</span> : null}
        </div>
        <div className="ov-chart-plot">
          <div className="ov-chart-area" onMouseLeave={() => setHover(null)}>
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={L('usageView.chartLabel')}>
              <defs>
                {shown.map((id) => (
                  <linearGradient key={id} id={`${gid}-${id}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={agentColor(agentOf(id))} stopOpacity={0.16} />
                    <stop offset="100%" stopColor={agentColor(agentOf(id))} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>
              {ticks.map((v) => <line key={v} x1={0} x2={W} y1={y(v)} y2={y(v)} className="ov-grid" vectorEffect="non-scaling-stroke" />)}
              <line x1={0} x2={W} y1={H} y2={H} className="ov-axis" vectorEffect="non-scaling-stroke" />
              {shown.map((id) => {
                const line = monotonePath(series.map((d, i) => [x(i), y(d.byAgent[id] ?? 0)] as const));
                return (
                  <g key={id}>
                    <path d={`${line}L${x(n - 1)},${H}L${x(0)},${H}Z`} fill={`url(#${gid}-${id})`} stroke="none" />
                    <path data-testid={`usage-line-${id}`} d={line} fill="none" stroke={agentColor(agentOf(id))} strokeWidth={1.75} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
                  </g>
                );
              })}
              {shown.length === 0 ? <line data-testid="usage-line-zero" x1={0} x2={W} y1={H - 1} y2={H - 1} className="ov-zero" vectorEffect="non-scaling-stroke" /> : null}
              {hover !== null && shown.length > 0 ? <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} className="ov-cursor" vectorEffect="non-scaling-stroke" /> : null}
              {series.map((d, i) => (
                <rect key={d.date} x={n <= 1 ? 0 : x(i) - W / (n - 1) / 2} width={n <= 1 ? W : W / (n - 1)} y={0} height={H} fill="transparent"
                  onMouseEnter={() => setHover(i)} data-testid={`usage-chart-day-${d.date}`} />
              ))}
            </svg>
            {point && hover !== null ? shown.map((id) => (
              <span key={id} className="ov-chart-dot" aria-hidden="true"
                style={{ left: `${tipX * 100}%`, top: `${(y(point.byAgent[id] ?? 0) / H) * 100}%`, background: agentColor(agentOf(id)) }} />
            )) : null}
            {shown.length === 0 ? <span className="ov-chart-empty muted small" data-testid="usage-chart-empty">{L('usageView.chartEmpty')}</span> : null}
            {point && hover !== null && shown.length > 0 ? (
              <div className={`ov-chart-tip${tipX < 0.15 ? ' at-start' : tipX > 0.85 ? ' at-end' : ''}`} role="tooltip" data-testid="usage-chart-tip" style={{ left: `${tipX * 100}%` }}>
                <strong>{fmt.day(point.date)}</strong>
                {shown.map((id) => (
                  <span key={id} className="ov-chart-tip-row">
                    <span className="ov-swatch" style={{ background: agentColor(agentOf(id)) }} />
                    <span className="ov-chart-tip-name">{agentOf(id)?.displayName ?? id}: </span>
                    <span className="ov-chart-tip-value">{fmt.full(point.byAgent[id] ?? 0)}</span>
                  </span>
                ))}
              </div>
            ) : null}
          </div>
          <div className="ov-chart-axis" aria-hidden="true">
            <span>{series[0] ? fmt.day(series[0].date) : ''}</span>
            <span>{series.at(-1) ? fmt.day(series.at(-1)!.date) : ''}</span>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Weeks of the heatmap to show for a range; null shows the whole year main sends. */
const HEAT_WEEKS: Record<UsageRange, number | null> = { '7d': 12, '1m': 12, '6m': 27, '1y': null, all: null };

/** The heatmap's days for a range: whole weeks from the end, so columns stay Monday-aligned (main starts the year on a Monday). */
export function heatmapDays(days: readonly UsageDay[], range: UsageRange): readonly UsageDay[] {
  const keep = HEAT_WEEKS[range];
  if (keep === null) return days;
  const weeks = Math.ceil(days.length / 7);
  return weeks <= keep ? days : days.slice((weeks - keep) * 7);
}

function Heatmap({ days: all, range, stats, fmt, L }: { days: readonly UsageDay[]; range: UsageRange; stats: UsageSummary['stats']; fmt: Fmt; L: Tr }) {
  const [hover, setHover] = useState<{ day: UsageDay; x: number; y: number } | null>(null);
  const days = heatmapDays(all, range);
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
      <div className="ov-panel-head">
        <h2 className="ov-panel-title"><Calendar size={15} aria-hidden="true" />{L('usageView.activity')}</h2>
      </div>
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

/** Agent filter: a menu instead of a pill row. All, then one row per agent. */
function AgentMenu({ agents, agentId, onPick, L }: { agents: readonly AgentView[]; agentId: string | null; onPick: (id: string | null) => void; L: Tr }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const selected = agents.find((a) => a.id === agentId) ?? null;
  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    root.current?.querySelector<HTMLButtonElement>('.ov-drop-menu button.on')?.focus();
    return () => { document.removeEventListener('pointerdown', onPointer); document.removeEventListener('keydown', onKey); };
  }, [open]);
  const choose = (id: string | null) => { onPick(id); setOpen(false); };
  const onMenuKey = (e: ReactKeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...(root.current?.querySelectorAll<HTMLButtonElement>('.ov-drop-menu button') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === 'ArrowDown' ? Math.min(items.length - 1, Math.max(0, i) + (i < 0 ? 0 : 1)) : Math.max(0, i - 1);
    e.preventDefault();
    items[next]?.focus();
  };
  return (
    <div className="ov-drop" ref={root}>
      <button type="button" className="ov-drop-btn" aria-haspopup="listbox" aria-expanded={open} aria-controls={menuId} aria-label={L('usageView.agentLabel')} onClick={() => setOpen((v) => !v)} data-testid="usage-agent-menu">
        {selected ? <AgentMark mark={selected.mark} size={14} /> : null}
        <span>{selected?.displayName ?? L('usageView.allAgents')}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open ? (
        <div className="ov-drop-menu" id={menuId} role="listbox" aria-label={L('usageView.agentLabel')} onKeyDown={onMenuKey}>
          <button type="button" role="option" aria-selected={agentId === null} className={agentId === null ? 'on' : ''} onClick={() => choose(null)} data-testid="usage-agent-all">{L('usageView.allAgents')}</button>
          {agents.map((a) => (
            <button key={a.id} type="button" role="option" aria-selected={agentId === a.id} className={agentId === a.id ? 'on' : ''} onClick={() => choose(a.id)} data-testid={`usage-agent-${a.id}`}>
              <AgentMark mark={a.mark} size={14} />{a.displayName}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** The header tile: the selected agent's logo, or every agent's logo when the filter is All. */
function HeaderMark({ agents, agentId }: { agents: readonly AgentView[]; agentId: string | null }) {
  const shown = agentId === null ? agents : agents.filter((a) => a.id === agentId);
  if (shown.length === 0) return <AgentMark mark="generic" size={24} />;
  if (shown.length === 1) return <AgentMark mark={shown[0]!.mark} size={24} />;
  return (
    <span className="ov-mark-stack">
      {shown.map((a) => <AgentMark key={a.id} mark={a.mark} size={18} />)}
    </span>
  );
}

export function Overview({ agents, onOpenChat, embedded = false }: {
  agents: readonly AgentView[] | null; onOpenChat: (chatId: string) => void;
  /** Inside the Settings pane: no page chrome, the pane's width and padding. */
  embedded?: boolean;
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
        <Stats totals={data.totals} previous={data.previous} series={data.series} topModel={data.topModel} topProject={data.topProject} fmt={fmt} L={L} />
        <Heatmap days={data.days} range={range} stats={data.stats} fmt={fmt} L={L} />
        <Chart series={data.series} agents={list} fmt={fmt} L={L} />
        <section className="ov-panel ov-table-panel">
          <div className="ov-tabbar">
            <div className="ov-tabs" role="tablist" aria-label={L('usageView.tabsLabel')}>
              <button type="button" role="tab" aria-selected={tab === 'events'} className={`ov-tab${tab === 'events' ? ' on' : ''}`} onClick={() => setTab('events')} data-testid="usage-tab-events"><List size={14} aria-hidden="true" />{L('usageView.events')}</button>
              <button type="button" role="tab" aria-selected={tab === 'chats'} className={`ov-tab${tab === 'chats' ? ' on' : ''}`} onClick={() => setTab('chats')} data-testid="usage-tab-chats"><MessageSquare size={14} aria-hidden="true" />{L('usageView.byChat')}</button>
            </div>
            {tab === 'events' ? (
              <label className="ov-search">
                <Search size={14} aria-hidden="true" />
                <input type="search" placeholder={L('usageView.search')} aria-label={L('usageView.search')} value={search} onChange={(e) => setSearch(e.target.value)} data-testid="usage-search" />
              </label>
            ) : (
              <span className="segmented ov-seg" role="radiogroup">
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
                      <th scope="col" className="ov-title-col">{L('usageView.chat')}</th>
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
                          <td className="ov-model"><span className="ov-trunc" title={e.model}>{e.model}</span></td>
                          <td className="ov-nowrap">{formatWhen(e.at)}</td>
                          <td className="ov-nowrap">{e.mode === 'auto-edit' ? L('usageView.modeAuto') : e.mode === 'ask' ? L('usageView.modeAsk') : L('usageView.unknown')}</td>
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
        <div className="ov-brand">
          <span className="ov-mark" aria-hidden="true" data-testid="usage-mark">
            <HeaderMark agents={list} agentId={agentId} />
          </span>
          <div className="ov-brand-text">
            <h1 className="ov-title">{L('usageView.title')}</h1>
            <p className="ov-subtitle">{L('usageView.subtitle')}</p>
          </div>
        </div>
        <div className="ov-filters">
          <span className="segmented ov-seg" role="radiogroup" aria-label={L('usageView.rangeLabel')}>
            {RANGES.map(([r, key]) => (
              <button key={r} type="button" role="radio" aria-checked={range === r} className={range === r ? 'on' : ''} onClick={() => pick(setRange)(r)} data-testid={`usage-range-${r}`}>{L(key)}</button>
            ))}
          </span>
          <AgentMenu agents={list} agentId={agentId} onPick={pick(setAgentId)} L={L} />
        </div>
      </div>
      {body}
    </div>
  );
  if (embedded) return content;
  return (
    <section className="page" data-testid="overview-page">
      <header className="topbar">
        <span className="grow" />
      </header>
      <div className="page-body">{content}</div>
    </section>
  );
}
