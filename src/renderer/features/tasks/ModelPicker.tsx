// The composer's one model menu, used by every composer (new chat, task chat, Labeo chat, New Task):
// - Trigger: a ghost Button with the agent's mark (or a sparkle for Auto) and "Opus 5.5 · High" / "Auto".
// - Menu (above the composer): "Auto" first (the default for new chats; it uses the current auto-routing, with the
//   "Implementation agent" setting as its agent), then one row per connected agent with
//   its current model on the right.
// - Hovering or clicking an agent row opens a side submenu with that agent's Model / Effort tabs. The submenu sits next
//   to the row, top-aligned with it, and flips left or up when there is no room (placeSubmenu); it has the parent's
//   width and look.
// - Locked (disabled, with a tooltip saying why) while a reply is queued, running or waiting on a decision.
// The model lists come from each agent's SDK at runtime (`agents:models`), with the adapter's small list as fallback.
// A fallback (offline / timeout — the same rows as the built-in menu) is shown but not kept: opening this menu, or
// the window coming back online, asks the SDK again.
// Keyboard: Enter/Space/ArrowDown on the trigger opens; Up/Down/Home/End move; Enter/Space pick; ArrowRight/Enter on
// an agent row opens its submenu (ArrowLeft/Esc there go back, ArrowRight switches tabs); Esc closes and refocuses
// the trigger; Tab closes; a click outside closes.
import { restoreFocus } from './composer-focus';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { EffortOption, ModelOption } from '../../../core/types/adapter';
import type { AgentMark as Mark } from '../../../core/types/agent';
import type { AgentView } from '../../../core/types/task-view';
import { t, type CopyKey } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import { Button } from '../../design-system/Button';
import { AgentMark, LucideIcon } from '../../design-system/icons';
import { Submenu } from '../../design-system/Menu';
import { useLocale } from '../labeo/hooks';

const DEFAULT: readonly ModelOption[] = [{ id: null, label: 'Default' }];
type Tab = 'model' | 'effort';

/** A one-word hint for the ends of the effort scale; the middle needs none. */
const HINT: Record<string, string> = { low: 'faster', max: 'deepest' };
const hintOf = (id: string) => HINT[id.slice(id.indexOf('=') + 1).toLowerCase()];

// ---- SDK list (one live list per agent per window, shared by every composer) ------------------------------------
interface Slot {
  promise: Promise<readonly ModelOption[]>;
  builtin: readonly ModelOption[] | undefined;
  settled: boolean;
  /** Resolved to the adapter's built-in menu. Shown for now; the next menu open or `online` fetches again. */
  provisional: boolean;
}
const cache = new Map<string, Slot>();
/** Agents whose last fetch failed or came back empty, so there is nothing in `cache` to retry from. */
const misses = new Map<string, readonly ModelOption[] | undefined>();
let lastTab: Tab = 'model'; // the submenu tab opened last time (per window)
let listRevision = 0;
const listWatchers = new Set<() => void>();
let onlineWired = false;

/** Test hook: forget the fetched lists and the remembered tab. */
export function resetModelCache(): void { cache.clear(); misses.clear(); lastTab = 'model'; }

/** The built-in menu and a fetched list are the same rows (no added description or effort levels). */
function sameModelList(list: readonly ModelOption[], builtin: readonly ModelOption[] | undefined): boolean {
  if (!builtin || builtin.length === 0 || list.length !== builtin.length) return false;
  return list.every((m, i) => {
    const b = builtin[i]!;
    return m.id === b.id && m.label === b.label && (m.description ?? '') === (b.description ?? '') && (m.efforts?.length ?? 0) === (b.efforts?.length ?? 0);
  });
}

function bumpModelLists(): void {
  listRevision += 1;
  for (const fn of listWatchers) fn();
}

function useModelListRevision(): number {
  const [n, setN] = useState(listRevision);
  useEffect(() => {
    const fn = () => setN(listRevision);
    listWatchers.add(fn);
    return () => { listWatchers.delete(fn); };
  }, []);
  return n;
}

/** Drop provisional and failed entries and fetch them again. No-op when every cached list is a live SDK result. */
function retryProvisional(): void {
  const jobs: { id: string; builtin: readonly ModelOption[] | undefined }[] = [];
  for (const [id, slot] of cache) if (slot.settled && slot.provisional) jobs.push({ id, builtin: slot.builtin });
  for (const [id, builtin] of misses) if (!jobs.some((j) => j.id === id)) jobs.push({ id, builtin });
  if (jobs.length === 0) return;
  for (const j of jobs) { cache.delete(j.id); misses.delete(j.id); void fetchModels(j.id, j.builtin); }
  bumpModelLists();
}

function watchOnline(): void {
  if (onlineWired || typeof window === 'undefined') return;
  onlineWired = true;
  window.addEventListener('online', () => { retryProvisional(); });
}

function fetchModels(agentId: string, builtin: readonly ModelOption[] | undefined): Promise<readonly ModelOption[]> {
  watchOnline();
  const hit = cache.get(agentId);
  if (hit) return hit.promise;
  const slot: Slot = { promise: Promise.resolve([]), builtin, settled: false, provisional: false };
  const promise = call('agents:models', { agentId }).then((l) => {
    if (!l || l.length === 0) throw new Error('empty');
    slot.settled = true;
    slot.provisional = sameModelList(l, builtin);
    if (!slot.provisional) misses.delete(agentId);
    return l;
  });
  promise.catch(() => {
    misses.set(agentId, builtin);
    if (cache.get(agentId)?.promise === promise) cache.delete(agentId);
  });
  slot.promise = promise;
  cache.set(agentId, slot);
  return promise;
}

/** The agent's model menu from its SDK; `fallback` until it arrives (or if it cannot be fetched). */
export function useAgentModels(agentId: string | undefined, fallback: readonly ModelOption[] | undefined): readonly ModelOption[] {
  const [models, setModels] = useState<readonly ModelOption[] | null>(null);
  const revision = useModelListRevision();
  const fallbackKey = fallback?.map((m) => `${m.id ?? ''}\0${m.label}\0${m.description ?? ''}\0${m.efforts?.length ?? 0}`).join('\n') ?? '';
  useEffect(() => {
    if (!agentId) return;
    let alive = true;
    fetchModels(agentId, fallback).then((l) => { if (alive) setModels(l); }, () => {});
    return () => { alive = false; };
  }, [agentId, fallbackKey, revision]); // eslint-disable-line react-hooks/exhaustive-deps
  return models ?? (fallback && fallback.length > 0 ? fallback : DEFAULT);
}

/** One connected agent's models for the grouped menu. */
export interface AgentModelGroup { readonly agentId: string; readonly name: string; readonly mark: Mark; readonly models: readonly ModelOption[] }

/** Every listed agent's model list for the grouped menu (same per-window cache as useAgentModels). */
export function useAgentModelGroups(agents: readonly Pick<AgentView, 'id' | 'displayName' | 'mark' | 'models'>[]): readonly AgentModelGroup[] {
  const [fetched, setFetched] = useState<Readonly<Record<string, readonly ModelOption[]>>>({});
  const ids = agents.map((a) => a.id).join('|');
  const revision = useModelListRevision();
  useEffect(() => {
    let alive = true;
    for (const a of agents) fetchModels(a.id, a.models).then((l) => { if (alive) setFetched((f) => ({ ...f, [a.id]: l })); }, () => {});
    return () => { alive = false; };
  }, [ids, revision]); // eslint-disable-line react-hooks/exhaustive-deps
  return agents.map((a) => ({ agentId: a.id, name: a.displayName, mark: a.mark, models: fetched[a.id] ?? (a.models && a.models.length > 0 ? a.models : DEFAULT) }));
}

/** The label of `model` in the agent's list (the id itself when the list no longer has it). */
export function useModelLabel(agent: Pick<AgentView, 'id' | 'models'> | undefined, model: string | null | undefined): string | null {
  const models = useAgentModels(agent?.id, agent?.models);
  if (!model) return null;
  return models.find((m) => m.id === model)?.label ?? model;
}

/** The effort levels the model offers (empty: no effort setting). */
export function effortsOf(models: readonly ModelOption[], model: string | null): readonly EffortOption[] {
  return models.find((m) => m.id === model)?.efforts ?? [];
}

/**
 * Splits an agent's list into the short list the submenu shows up front and the rest (behind "Show more models").
 * Short list, in the agent's own order: Default, Auto (when the agent reports one), `keep` (the selected model, even
 * an older version) and the newest model of each family. All derived at runtime from the names:
 * - family = the name up to its first digit ("Claude Opus 4.5" → "claude opus", "GPT-5.1 Codex" → "gpt"); a name
 *   without a version is its own family;
 * - newest = the highest version number in the name.
 */
export function splitModels(models: readonly ModelOption[], keep: string | null = null): { readonly main: readonly ModelOption[]; readonly more: readonly ModelOption[] } {
  const family = (m: ModelOption) => {
    const l = m.label.trim().toLowerCase();
    const head = l.split(/\d/)[0]!.replace(/[^a-z]+$/, '').trim();
    return head || l;
  };
  // A bare name ("Opus") keeps its version in `description` ("Claude Opus 4.6"); a name that already has digits does not.
  const version = (m: ModelOption) => {
    const src = /\d/.test(m.label) ? m.label : `${m.label} ${m.description ?? ''}`;
    return (src.match(/\d+(?:\.\d+)*/)?.[0] ?? '').split('.').filter(Boolean).map(Number);
  };
  const newer = (a: number[], b: number[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return d > 0; } return false; };
  const isAutoModel = (m: ModelOption) => m.id?.toLowerCase() === 'auto' || m.label.trim().toLowerCase() === 'auto';
  const best = new Map<string, ModelOption>();
  for (const m of models) {
    if (m.id === null) continue;
    const f = family(m); const cur = best.get(f);
    if (!cur || newer(version(m), version(cur))) best.set(f, m);
  }
  const shown = new Set(best.values());
  const up = (m: ModelOption) => m.id === null || isAutoModel(m) || (keep !== null && m.id === keep) || shown.has(m);
  return { main: models.filter(up), more: models.filter((m) => !up(m)) };
}

/** What the composer will run with. agentId null = Auto (model null; the effort applies to Auto's agent). */
export interface ModelChoice { readonly agentId: string | null; readonly model: string | null; readonly effort: string | null }

type Row =
  | { readonly kind: 'auto'; readonly key: string }
  | { readonly kind: 'agent'; readonly key: string; readonly agentId: string; readonly label: string; readonly mark: Mark };
type SubRow = { readonly key: string; readonly id: string | null; readonly label: string; readonly hint?: string | undefined; readonly detail?: string | undefined; readonly toggle?: 'more' | 'fewer' };

/**
 * The SDK's `description` when the visible name has no version of its own: "Opus" / "Sonnet" / "Haiku" / "Default model".
 * A name that already contains a version ("Opus 4.6") leaves the description off the row.
 */
export function modelRowDetail(label: string, description: string | undefined): string | undefined {
  const d = description?.trim();
  if (!d) return undefined;
  if (/\d/.test(label)) return undefined;
  if (d.toLowerCase() === label.trim().toLowerCase()) return undefined;
  return d;
}

/**
 * Claude's menu label is the family ("Opus") and the catalog name is the start of `description`
 * ("Opus 5.5 · Best for everyday, complex tasks"). That catalog name is the row title.
 */
export function catalogName(label: string, description: string | undefined): { label: string; detail?: string } {
  const name = label.trim();
  const desc = description?.trim() ?? '';
  const parts = desc.split(/\s·\s/).map((p) => p.trim()).filter(Boolean);
  const head = parts[0] ?? '';
  const rest = parts.slice(1).filter((p) => !p.startsWith('$')).join(' · ');
  const bare = !/\d/.test(name);
  const isDefault = /^(default\b|\u65e2\u5b9a)/i.test(name);
  if (bare && head && /\d/.test(head) && head.length <= 40 && !head.includes('(')) {
    if (isDefault) return { label: name, detail: head };
    return rest ? { label: head, detail: rest } : { label: head };
  }
  const current = desc.match(/currently\s+([^)·]+)/i)?.[1]?.trim();
  if (bare && current && /\d/.test(current)) return { label: name, detail: current };
  const detail = modelRowDetail(name, desc);
  return detail ? { label: name, detail } : { label: name };
}

/** A model + effort per agent (Labeo keeps one per agent; other composers derive it from `value`). */
export type AgentPicks = Readonly<Record<string, { readonly model: string | null; readonly effort: string | null }>>;

export function ModelMenu({ agents, value, onChange, autoAgentId, autoModel = null, picks, disabled = false, lockedHint, testId = 'model-menu' }: {
  /** The connected agents to list (callers pass the ready ones, plus the agent of an existing session). */
  agents: readonly AgentView[];
  value: ModelChoice;
  onChange: (next: ModelChoice) => void;
  /** The agent Auto runs on (the "Implementation agent", or the session's agent in an existing chat). */
  autoAgentId: string | null;
  /** The model Auto runs on, for its effort levels (null: the agent's default). */
  autoModel?: string | null;
  /** Each agent's own model + effort, shown on its row (absent: derived from `value`). */
  picks?: AgentPicks | undefined;
  disabled?: boolean;
  /** The trigger's tooltip while `disabled` (why the model can't change now). */
  lockedHint?: string | undefined;
  testId?: string;
}) {
  const locale = useLocale();
  const L = (k: CopyKey, p: Record<string, string> = {}) => t(k, p, locale);
  const groups = useAgentModelGroups(agents);
  const isAuto = value.agentId === null;
  const groupOf = (id: string | null) => groups.find((g) => g.agentId === id);
  const modelsOf = (id: string | null) => groupOf(id)?.models ?? DEFAULT;

  /** The model + effort an agent row stands for: the live pick for the chosen agent, else its own pick. */
  const pickFor = (agentId: string): { model: string | null; effort: string | null; auto: boolean } => {
    if (value.agentId === agentId) return { model: value.model, effort: value.effort, auto: false };
    if (isAuto && agentId === autoAgentId) return { model: autoModel, effort: value.effort, auto: true };
    const p = picks?.[agentId];
    return { model: p?.model ?? null, effort: p?.effort ?? null, auto: false };
  };
  const labelOf = (agentId: string, model: string | null) => {
    if (!model) return L('ws.defaultModel');
    const m = modelsOf(agentId).find((x) => x.id === model);
    return m ? catalogName(m.label, m.description).label : model;
  };
  const effortsFor = (agentId: string): readonly EffortOption[] => effortsOf(modelsOf(agentId), pickFor(agentId).model);
  const rowValue = (agentId: string) => {
    const p = pickFor(agentId);
    const m = p.auto && !p.model ? L('ws.autoModel') : labelOf(agentId, p.model);
    const e = effortsFor(agentId).find((x) => x.id === p.effort);
    return e ? `${m} · ${e.label}` : m;
  };

  const rows: Row[] = [
    { kind: 'auto', key: 'auto' },
    ...groups.map((g): Row => ({ kind: 'agent', key: g.agentId, agentId: g.agentId, label: g.name, mark: g.mark })),
  ];
  const isSel = (r: Row) => (r.kind === 'auto' ? isAuto : r.agentId === value.agentId);

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [subFor, setSubFor] = useState<string | null>(null);
  const [tabPick, setTab] = useState<Tab>(lastTab);
  const [subActive, setSubActive] = useState(0);
  /** Agents whose full model list is expanded; only while the menu is open. */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const subAnchor = useRef<HTMLDivElement | null>(null);
  const rowEls = useRef(new Map<string, HTMLDivElement>());
  const sub = useRef<HTMLDivElement>(null);
  const subList = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const baseId = useId();

  const subGroup = groupOf(subFor);
  const subPick = subFor ? pickFor(subFor) : null;
  const subEfforts = subFor ? effortsFor(subFor) : [];
  // The agent says this model has no effort setting: the Effort tab is disabled and the Model tab shows instead.
  const effortOff = !!subFor && !!subPick && modelsOf(subFor).find((m) => m.id === subPick.model)?.effortUnsupported === true;
  const tab: Tab = effortOff ? 'model' : tabPick;
  const subEffortSel = subEfforts.find((e) => e.id === subPick?.effort) ?? null;
  const modelRows = (agentId: string): SubRow[] => {
    const all = modelsOf(agentId);
    const { main, more } = splitModels(all, pickFor(agentId).model);
    const row = (m: ModelOption): SubRow => {
      const raw = m.id === null ? L('ws.defaultModel') : m.label;
      const shown = catalogName(raw, m.description);
      return { key: m.id === null ? '__default' : `model:${m.id}`, id: m.id, label: shown.label, detail: shown.detail };
    };
    if (more.length === 0) return all.map(row);
    return expanded.has(agentId)
      ? [...all.map(row), { key: '__fewer', id: null, label: L('ws.showFewerModels'), toggle: 'fewer' }]
      : [...main.map(row), { key: '__more', id: null, label: L('ws.showMoreModels'), toggle: 'more' }];
  };
  const subRows: SubRow[] = !subFor ? [] : tab === 'model'
    ? modelRows(subFor)
    : subEfforts.length === 0 ? [] : [{ key: '__default', id: null, label: L('ws.defaultEffort') }, ...subEfforts.map((e) => ({ key: `effort:${e.id}`, id: e.id, label: e.label, hint: hintOf(e.id) }))];
  const subSel = (r: SubRow) => (r.toggle ? false : tab === 'model' ? value.agentId === subFor && r.id === value.model : r.id === (subEffortSel?.id ?? null));

  const n = rows.length;
  const show = () => { retryProvisional(); const s = rows.findIndex(isSel); setActive(s >= 0 ? s : 0); setSubFor(null); setOpen(true); };
  const close = (refocus: boolean) => { setOpen(false); setSubFor(null); setExpanded(new Set()); if (refocus) restoreFocus(trigger.current); };
  const openSub = (agentId: string, focus: boolean) => {
    subAnchor.current = rowEls.current.get(agentId) ?? null;
    if (subFor !== agentId) setTab(lastTab);
    setSubFor(agentId);
    if (focus) setTimeout(() => subList.current?.focus({ preventScroll: true }), 0);
  };
  const closeSub = () => { setSubFor(null); menu.current?.focus(); };
  const switchTab = (next: Tab) => { if (next === 'effort' && effortOff) return; lastTab = next; setTab(next); };

  const choose = (i: number) => {
    const r = rows[i];
    if (!r) return;
    if (r.kind === 'agent') { openSub(r.agentId, true); return; }
    if (!isAuto) onChange({ agentId: null, model: null, effort: null });
    close(true);
  };
  const chooseSub = (i: number) => {
    const r = subRows[i];
    if (!r || !subFor || !subPick) return;
    if (r.toggle) { // expand / collapse in place; the menu stays open and focus stays in the list
      const next = new Set(expanded);
      if (r.toggle === 'more') next.add(subFor); else next.delete(subFor);
      setExpanded(next);
      subList.current?.focus({ preventScroll: true });
      return;
    }
    if (tab === 'model') {
      if (subFor !== value.agentId || r.id !== value.model) onChange({ agentId: subFor, model: r.id, effort: null });
    } else if (subFor === value.agentId || subPick.auto) {
      if (r.id !== (subEffortSel?.id ?? null)) onChange({ ...value, effort: r.id });
    } else onChange({ agentId: subFor, model: subPick.model, effort: r.id }); // effort for another agent: switch to it
    close(true);
  };

  useEffect(() => { if (open) menu.current?.focus(); }, [open]);
  useEffect(() => { if (subFor) { const s = subRows.findIndex(subSel); setSubActive(s >= 0 ? s : 0); } }, [subFor, tab]); // eslint-disable-line react-hooks/exhaustive-deps
  // Bring the selected item into view once, when the submenu opens or its tab changes; never on hover or re-render.
  useEffect(() => {
    if (!subFor) return;
    const id = requestAnimationFrame(() => subList.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }));
    return () => cancelAnimationFrame(id);
  }, [subFor, tab]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const node = e.target as Node;
      if (!root.current?.contains(node) && !sub.current?.contains(node)) close(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (disabled) close(false); }, [disabled]); // eslint-disable-line react-hooks/exhaustive-deps

  const onTriggerKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') { e.preventDefault(); show(); }
  };
  const onMenuKey = (e: KeyboardEvent) => {
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); setActive((i) => (i + 1) % n); break;
      case 'ArrowUp': e.preventDefault(); setActive((i) => (i - 1 + n) % n); break;
      case 'Home': e.preventDefault(); setActive(0); break;
      case 'End': e.preventDefault(); setActive(n - 1); break;
      case 'ArrowRight': { const r = rows[active]; if (r?.kind === 'agent') { e.preventDefault(); openSub(r.agentId, true); } break; }
      case 'Enter': case ' ': e.preventDefault(); choose(active); break;
      // stopPropagation: Esc closes only the menu, not the surrounding view.
      case 'Escape': e.preventDefault(); e.stopPropagation(); close(true); break;
      case 'Tab': close(false); break;
    }
  };
  const sn = subRows.length;
  const onSubKey = (e: KeyboardEvent) => {
    e.stopPropagation(); // the submenu is portaled but React bubbles its keys to the parent menu; handle them here only
    switch (e.key) {
      case 'ArrowLeft': case 'Escape': e.preventDefault(); closeSub(); break;
      case 'ArrowRight': e.preventDefault(); switchTab(tab === 'model' ? 'effort' : 'model'); break;
      case 'ArrowDown': e.preventDefault(); if (sn) setSubActive((i) => (i + 1) % sn); break;
      case 'ArrowUp': e.preventDefault(); if (sn) setSubActive((i) => (i - 1 + sn) % sn); break;
      case 'Home': e.preventDefault(); setSubActive(0); break;
      case 'End': e.preventDefault(); setSubActive(Math.max(0, sn - 1)); break;
      case 'Enter': case ' ': e.preventDefault(); chooseSub(subActive); break;
      case 'Tab': close(false); break;
    }
  };

  const triggerText = isAuto
    ? (() => { const e = autoAgentId ? effortsFor(autoAgentId).find((x) => x.id === value.effort) : undefined; return e ? `${L('ws.autoModel')} · ${e.label}` : L('ws.autoModel'); })()
    : (() => {
        const id = value.agentId!;
        const m = value.model ? labelOf(id, value.model) : groupOf(id) ? L('ws.agentDefaultModel', { agent: groupOf(id)!.name }) : L('ws.defaultModel');
        const e = effortsFor(id).find((x) => x.id === value.effort);
        return e ? `${m} · ${e.label}` : m;
      })();
  const triggerMark: Mark | null = isAuto ? null : groupOf(value.agentId)?.mark ?? agents.find((a) => a.id === value.agentId)?.mark ?? 'generic';
  const optId = (i: number) => `${baseId}-opt-${i}`;
  const subId = (i: number) => `${baseId}-sub-${i}`;

  const tabBtn = (id: Tab, label: string, off = false) => (
    // aria-disabled, not disabled: a disabled button gets no hover, so its tooltip would never show.
    <button
      type="button" role="tab" aria-selected={tab === id} aria-disabled={off || undefined} tabIndex={-1} className={`seg-tab${tab === id ? ' is-on' : ''}`}
      title={off ? L('ws.effortUnavailable') : undefined}
      onMouseDown={(e) => e.preventDefault() /* keep focus on the list */} onClick={() => { if (off) return; switchTab(id); subList.current?.focus({ preventScroll: true }); }} data-testid={`${testId}-tab-${id}`}
    >{label}</button>
  );

  // The menu opens above the composer; tell the submenu so it grows up too and never drops below the composer.
  const [opensUp, setOpensUp] = useState(true);
  useLayoutEffect(() => {
    if (!open || !menu.current || !trigger.current) return;
    const m = menu.current.getBoundingClientRect(); const t = trigger.current.getBoundingClientRect();
    const up = m.height === 0 && t.height === 0 ? true : m.bottom <= t.top + 1;
    if (up !== opensUp) setOpensUp(up);
  });
  return (
    <div className="agent-picker" ref={root}>
      <Button
        ref={trigger} variant="ghost" size="sm" className="agent-picker-trigger" disabled={disabled}
        aria-haspopup="menu" aria-expanded={open} aria-label={`${L('ws.model')}: ${triggerText}`} title={disabled && lockedHint ? lockedHint : L('ws.model')}
        onClick={() => (open ? close(false) : show())} onKeyDown={onTriggerKey}
        data-testid={testId} data-agent={value.agentId ?? 'auto'} data-value={value.model ?? ''} data-effort={value.effort ?? ''}
      >
        {triggerMark ? <AgentMark mark={triggerMark} size={13} /> : <LucideIcon name="sparkles" size={13} className="model-menu-auto-icon" />}
        <span className="agent-picker-name">{triggerText}</span>
        <LucideIcon name="chevronDown" size={12} className="agent-picker-chevron" />
      </Button>
      {open ? (
        <div
          ref={menu} role="menu" tabIndex={-1} aria-label={L('ws.model')} aria-activedescendant={optId(active)} onKeyDown={onMenuKey}
          className="agent-picker-menu model-menu" data-opens={opensUp ? 'up' : 'down'} data-testid={`${testId}-menu`}
        >
          <div className="model-menu-list">
            {rows.map((r, i) => {
              const sel = isSel(r);
              const agent = r.kind === 'agent';
              const expanded = agent && subFor === r.agentId;
              return (
                <div
                  key={r.key} id={optId(i)}
                  ref={agent ? (el) => { if (el) rowEls.current.set(r.agentId, el); else rowEls.current.delete(r.agentId); } : undefined}
                  role={agent ? 'menuitem' : 'menuitemradio'} aria-checked={agent ? undefined : sel}
                  aria-haspopup={agent ? 'dialog' : undefined} aria-expanded={agent ? expanded : undefined}
                  className={`agent-picker-option${i === active || expanded ? ' is-active' : ''}${sel ? ' is-selected' : ''}`}
                  onMouseMove={() => {
                    if (i !== active) setActive(i);
                    if (agent) { if (!expanded) openSub(r.agentId, false); } else if (subFor) setSubFor(null);
                  }}
                  onMouseDown={(e) => e.preventDefault() /* keep focus on the menu */}
                  onClick={() => choose(i)}
                  title={agent && !isAuto && r.agentId !== value.agentId ? L('ws.otherAgentHint') : undefined}
                  data-testid={agent ? `${testId}-agent-${r.agentId}` : `${testId}-option-auto`}
                >
                  {agent ? <AgentMark mark={r.mark} size={14} /> : <LucideIcon name="sparkles" size={14} className="model-menu-auto-icon" />}
                  <span className="agent-picker-option-name">{agent ? r.label : L('ws.autoModel')}</span>
                  {agent ? <span className="agent-picker-reason" data-testid={`${testId}-agent-${r.agentId}-value`}>{rowValue(r.agentId)}</span> : null}
                  {sel ? <span className="sel-dot" aria-hidden="true" /> : null}
                  {agent ? <LucideIcon name="chevronRight" size={12} className="agent-picker-chevron" /> : null}
                </div>
              );
            })}
          </div>
          {subFor && subGroup ? (
            <Submenu key={subFor} anchor={subAnchor} surfaceRef={sub} className="agent-picker-menu model-menu is-submenu" testId={`${testId}-sub`} label={L('ws.agentModels', { agent: subGroup.name })}>
              <div className="seg" role="tablist" aria-label={L('ws.agentModels', { agent: subGroup.name })}>
                {tabBtn('model', L('ws.model'))}
                {tabBtn('effort', L('ws.effort'), effortOff)}
              </div>
              <div
                ref={subList} role="listbox" tabIndex={-1} aria-label={tab === 'model' ? L('ws.model') : L('ws.effort')}
                aria-activedescendant={sn ? subId(subActive) : undefined} onKeyDown={onSubKey} className="model-menu-list" data-testid={`${testId}-sub-list`} data-agent={subFor}
              >
                {tab === 'effort' && subEfforts.length === 0
                  ? <p className="model-menu-empty" data-testid={`${testId}-no-effort`}>{L('ws.noEffort')}</p>
                  : subRows.map((r, i) => {
                      const sel = subSel(r);
                      return (
                        <div
                          key={r.key} id={subId(i)} role="option" aria-selected={sel}
                          className={`agent-picker-option${i === subActive ? ' is-active' : ''}${sel ? ' is-selected' : ''}${r.detail ? ' has-detail' : ''}`}
                          onMouseMove={() => { if (i !== subActive) setSubActive(i); }}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => chooseSub(i)} data-testid={r.toggle ? `${testId}-show-${r.toggle}` : `${testId}-sub-option-${r.id ?? 'default'}`}
                          data-toggle={r.toggle}
                        >
                          {r.toggle ? <LucideIcon name="chevronDown" size={14} className={`agent-picker-chevron${r.toggle === 'fewer' ? ' is-open' : ''}`} />
                            : tab === 'model' ? <AgentMark mark={subGroup.mark} size={14} /> : null}
                          <span className="agent-picker-option-name">
                            {r.label}
                            {r.detail ? <span className="model-menu-detail">{r.detail}</span> : null}
                          </span>
                          {r.hint ? <span className="agent-picker-reason">{r.hint}</span> : null}
                          {sel ? <span className="sel-dot" aria-hidden="true" /> : null}
                        </div>
                      );
                    })}
              </div>
            </Submenu>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
