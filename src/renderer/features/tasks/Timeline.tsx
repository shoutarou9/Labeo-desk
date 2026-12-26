import { Button } from '../../design-system/Button';
// The task as a conversation (Rev 16): the instruction as the user's message, the activity, then the inline cards
// (decisions, failure, result) passed in as `footer`. The activity is virtualized with measured row heights: only rows
// near the viewport are in the DOM, whatever the length. It follows the end until the user scrolls up.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ActivityEntry } from '../../../core/types/events';
import type { SavedAttachment } from '../../../core/types/attachment';
import type { AgentMark as Mark } from '../../../core/types/agent';
import { t } from '../../../shared/copy/catalogue';
import { AgentMark, Icon } from '../../design-system/icons';
import { stripGoalNote, type ActivityStore } from './activity-store';
import { SentAttachments } from './Attachments';
import { Markdown, renderInline } from '../../design-system/Markdown';
import { FileEditRow } from './Approvals';

/** First guess per kind; replaced by the measured height once a row has been on screen. */
const ESTIMATE: Record<ActivityEntry['kind'], number> = { message: 52, tool: 30, files: 30, progress: 30, decision: 30, status: 28 };
const OVERSCAN = 400;
const keyOf = (e: ActivityEntry) => `${e.runId}:${e.seq}`;
const expandable = (e: ActivityEntry) => e.kind === 'tool' || e.kind === 'files' || ((e.kind === 'decision' || e.kind === 'status') && e.text.length > 120);

/** The user's message: attachments above, right-aligned; then a text-only bubble (none when there is no text). */
export function UserMessage({ taskId, runId, text, attachments, testId }: {
  taskId: string; runId: string; text: string; attachments?: readonly SavedAttachment[] | null | undefined; testId: string;
}) {
  return (
    <div className="tl-user" data-testid={testId}>
      {attachments && attachments.length > 0 ? <SentAttachments taskId={taskId} runId={runId} attachments={attachments} /> : null}
      {text.trim() ? <p className="tl-bubble pre-wrap" data-testid="user-bubble">{renderInline(text)}</p> : null}
    </div>
  );
}

/** The agent and model that ran a reply (a small label above the run's first agent message). */
export interface RanLabel { readonly agentName: string; readonly agentMark: Mark; readonly model: string | null }

function RanWith({ ran }: { ran: RanLabel }) {
  return (
    <div className="tl-ran" data-testid="ran-with">
      <AgentMark mark={ran.agentMark} size={12} />
      <span>{t('ws.ranWith', { agent: ran.agentName, model: ran.model ?? t('ws.defaultModel') })}</span>
    </div>
  );
}

const Row = memo(function Row({ taskId, e, index, top, selected, open, onToggle, measure, ran }: {
  taskId: string; e: ActivityEntry; index: number; top: number; selected: boolean; open: boolean; onToggle: (k: string) => void; measure: (k: string, el: HTMLElement | null) => void;
  ran?: RanLabel | undefined;
}) {
  const k = keyOf(e);
  const claim = e.kind === 'progress' && e.source === 'labeo-mcp';
  const time = e.at.slice(11, 19);
  const paths = e.paths.length > 0 ? <span className="tl-paths"> {e.paths.slice(0, 3).join(', ')}{e.paths.length > 3 ? ` +${e.paths.length - 3}` : ''}</span> : null;
  let body: ReactNode;
  if (e.kind === 'message' && e.source === 'user') {
    body = <UserMessage taskId={taskId} runId={e.runId} text={e.text} attachments={e.attachments} testId="follow-up-message" />;
  }
  else if (e.kind === 'message') body = <>{ran ? <RanWith ran={ran} /> : null}<Markdown text={e.text} className="tl-message" /></>;
  // An agent's question (old `labeo_request_decision`) reads as a normal message; the reply comes from the composer.
  else if (e.kind === 'decision' && e.source === 'labeo-mcp') body = <Markdown text={e.text.replace(/^Asks: /, '')} className="tl-message" testId="agent-question" />;
  else if (e.kind === 'progress') body = <div className="tl-line"><span className="tl-kind kind-progress">{claim ? t('detail.agentClaim') : 'Progress'}</span><span className="tl-text">{e.text}</span></div>;
  else if (e.kind === 'status') body = <div className="tl-line tl-status"><span className="tl-text">{e.text}</span></div>;
  // One file edited by the agent: a compact file row (name, +/− lines) that opens the diff in place.
  else if (e.kind === 'files' && e.source === 'agent-stream' && e.paths.length === 1) body = <FileEditRow taskId={taskId} path={e.paths[0]!} lines={e.lines} open={open} onToggle={() => onToggle(k)} />;
  else {
    const label = e.kind === 'tool' ? 'Tool' : e.kind === 'files' ? t('detail.files') : 'Decision';
    body = (
      <>
        <div className="tl-line">
          {expandable(e) ? <Icon name="chevron" size={12} className={`chev${open ? ' open' : ''}`} /> : null}
          <span className={`tl-kind kind-${e.kind}`}>{label}</span>
          <span className="tl-text">{e.text}{open ? null : paths}</span>
        </div>
        {open ? (
          <div className="tl-detail" data-testid="live-detail">
            <p className="pre-wrap">{e.text}</p>
            {e.paths.length > 0 ? <ul className="mono small">{e.paths.map((p) => <li key={p}>{p}</li>)}</ul> : null}
          </div>
        ) : null}
      </>
    );
  }
  return (
    <div
      ref={(el) => measure(k, el)} role="option" aria-selected={selected} aria-expanded={expandable(e) ? open : undefined} id={`live-${index}`}
      data-testid="live-row" data-kind={e.kind} data-key={k} title={time}
      className={`tl-row tl-${e.kind}${e.kind === 'message' && e.source === 'user' ? ' tl-turn-user' : ''}${selected ? ' selected' : ''}${expandable(e) ? ' expandable' : ''}`}
      style={{ transform: `translateY(${top}px)` }}
      onClick={() => { if (expandable(e)) onToggle(k); }}
    >
      {body}
    </div>
  );
});

export interface TimelineProps {
  /** For loading sent attachments (images) of this chat. */
  readonly taskId?: string;
  readonly store: ActivityStore;
  readonly version: number;
  readonly state: 'loading' | 'ready' | 'error';
  readonly instruction: string;
  readonly agentName: string;
  readonly agentMark: Mark;
  /** Inline cards after the activity: resumed note, failure, decisions, result, runs. */
  readonly footer: ReactNode;
  /** Changes when the footer changes, so a following view stays at the end. */
  readonly footerKey: string;
  /** Per run: the agent and model that ran it, shown on the run's first reply. */
  readonly runLabels?: Readonly<Record<string, RanLabel>> | undefined;
}

export function Timeline({ taskId = '', store, version, state, instruction, agentName, agentMark, footer, footerKey, runLabels }: TimelineProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const listEl = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  const observed = useRef(new Map<string, HTMLElement>());
  const [measured, setMeasured] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(600);
  const [follow, setFollow] = useState(true);
  const [selected, setSelected] = useState<number | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const count = store.size;

  const ro = useMemo(() => (typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
    let changed = false;
    for (const en of entries) {
      const el = en.target as HTMLElement; const k = el.dataset.key; const h = el.offsetHeight;
      if (k && h > 0 && heights.current.get(k) !== h) { heights.current.set(k, h); changed = true; }
    }
    if (changed) setMeasured((n) => n + 1);
  }) : null), []);
  useEffect(() => () => ro?.disconnect(), [ro]);
  const measure = useCallback((k: string, el: HTMLElement | null) => {
    const prev = observed.current.get(k);
    if (prev && prev !== el) { ro?.unobserve(prev); observed.current.delete(k); }
    if (el && prev !== el) { observed.current.set(k, el); ro?.observe(el); }
  }, [ro]);

  // Row offsets from measured heights (estimates until measured). O(n) per change, fine at 10^5 rows.
  const offsets = useMemo(() => {
    const out = new Float64Array(count + 1);
    for (let i = 0; i < count; i++) { const e = store.at(i)!; out[i + 1] = out[i]! + (heights.current.get(keyOf(e)) ?? ESTIMATE[e.kind]); }
    return out;

  }, [store, version, count, measured, open]);
  const total = offsets[count] ?? 0;

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const update = () => setViewport(el.clientHeight || 600);
    const r = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    r?.observe(el);
    update();
    return () => r?.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && follow) { el.scrollTop = el.scrollHeight; setScrollTop(el.scrollTop); }
  }, [follow, total, footerKey, version]);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    setScrollTop(el.scrollTop);
    setFollow(el.scrollTop + el.clientHeight >= el.scrollHeight - 48);
  }, []);

  const toggle = useCallback((k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; }), []);

  // Visible window: binary search the offsets around the viewport (relative to the list's top inside the scroller).
  const listTop = listEl.current?.offsetTop ?? 0;
  const lo = Math.max(0, scrollTop - listTop - OVERSCAN);
  const hi = scrollTop - listTop + viewport + OVERSCAN;
  const find = (y: number) => { let a = 0; let b = count; while (a < b) { const m = (a + b) >> 1; if (offsets[m + 1]! <= y) a = m + 1; else b = m; } return a; };
  const first = count === 0 ? 0 : find(lo);
  const last = count === 0 ? 0 : Math.min(count, find(hi) + 1);
  const rows = store.slice(first, last);
  // The first agent message of each run carries the run's label (recomputed only when a label changes).
  const labelSig = runLabels ? Object.entries(runLabels).map(([k, v]) => `${k}:${v.agentName}:${v.model ?? ''}`).join('|') : '';
  const labelKeys = useMemo(() => {
    const out = new Map<string, RanLabel>();
    if (!runLabels) return out;
    const seen = new Set<string>();
    for (let i = 0; i < count; i++) {
      const e = store.at(i)!;
      if (e.kind !== 'message' || e.source !== 'agent-stream' || seen.has(e.runId)) continue;
      seen.add(e.runId);
      const l = runLabels[e.runId];
      if (l) out.set(keyOf(e), l);
    }
    return out;
  }, [store, version, count, labelSig]); // eslint-disable-line react-hooks/exhaustive-deps
  const firstAtt = useMemo(() => store.instructionAttachments(), [store, version]); // eslint-disable-line react-hooks/exhaustive-deps

  const onKey = (e: React.KeyboardEvent) => {
    if (count === 0) return;
    const cur = selected ?? count - 1;
    const go = (i: number) => {
      const n = Math.max(0, Math.min(count - 1, i));
      setSelected(n); setFollow(n === count - 1);
      const el = scroller.current;
      const top = listTop + offsets[n]!; const bottom = listTop + offsets[n + 1]!;
      if (el && (top < el.scrollTop || bottom > el.scrollTop + el.clientHeight)) el.scrollTop = top - el.clientHeight / 2;
    };
    if (e.key === 'ArrowDown') { e.preventDefault(); go(cur + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); go(cur - 1); }
    else if (e.key === 'Home') { e.preventDefault(); go(0); }
    else if (e.key === 'End') { e.preventDefault(); go(count - 1); setFollow(true); }
    else if ((e.key === 'Enter' || e.key === ' ') && selected !== null) { const x = store.at(selected); if (x && expandable(x)) { e.preventDefault(); toggle(keyOf(x)); } }
    else if (e.key === 'Escape' && selected !== null) { e.stopPropagation(); setSelected(null); }
  };
  useEffect(() => { if (selected !== null && selected >= count) setSelected(null); }, [count, selected]);

  return (
    <div className="timeline-wrap">
      <div className="timeline" ref={scroller} onScroll={onScroll} data-testid="timeline">
        <div className="chat-column timeline-inner" data-chat-column="">
          <UserMessage taskId={taskId} runId={firstAtt?.runId ?? ''} text={stripGoalNote(instruction)} attachments={firstAtt?.attachments} testId="instruction" />
          <div className="tl-agent-head"><AgentMark mark={agentMark} size={14} /><span>{agentName}</span></div>
          {state === 'loading' && count === 0 ? <p className="muted small" data-testid="live-loading">{t('detail.liveLoading')}</p> : null}
          {state === 'error' && count === 0 ? <p className="notice notice-error" role="alert">{t('common.error')}</p> : null}
          {state === 'ready' && count === 0 ? <p className="muted small" data-testid="live-empty">{t('detail.liveEmpty')}</p> : null}
          <div
            ref={listEl} className="tl-list" tabIndex={0} role="listbox" aria-label={t('detail.live')}
            aria-activedescendant={selected !== null ? `live-${selected}` : undefined} onKeyDown={onKey}
            data-testid="live-box" data-count={count} style={{ height: total }}
          >
            {rows.map((e, k) => {
              const i = first + k;
              return <Row key={keyOf(e)} taskId={taskId} e={e} index={i} top={offsets[i]!} selected={i === selected} open={open.has(keyOf(e))} onToggle={toggle} measure={measure} ran={labelKeys.get(keyOf(e))} />;
            })}
          </div>
          <div className="tl-footer">{footer}</div>
        </div>
      </div>
      {!follow && count > 0 ? (
        <Button variant="secondary" size="sm" className="jump-latest" onClick={() => { setFollow(true); setSelected(null); }} data-testid="jump-latest"><Icon name="arrowDown" size={14} />{t('detail.jumpToLatest')}</Button>
      ) : null}
    </div>
  );
}
