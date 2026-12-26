// The composer's one model menu, used by every composer (new chat, task chat, Labeo chat, New Task):
// - Trigger: a ghost Button with the agent's mark and "Opus 5.5 · High" / "{agent} default".
// - Menu (above the composer): a card listing every agent (connected first, then disconnected). A connected row
//   shows its current model (when one is picked) and a chevron; a disconnected row is blocked and grayed.
//   Clicking a connected agent keeps the agent list on the right and opens that agent's Model / Effort list on the left.
//   ArrowLeft / Backspace returns focus to the agent list.
//   On open and on window resize the card's right edge lines up with the trigger, and it stays inside the window
//   with 8px side margins (placeModelMenu): shift when it would overflow, and shrink when the window itself is narrower.
// - Locked (disabled, with a tooltip saying why) while a reply is queued, running or waiting on a decision.
// The model lists come from each connected agent's SDK at runtime (`agents:models`), with the adapter's small list as
// fallback. Disconnected agents are not fetched. A fallback (offline / timeout — the same rows as the built-in menu)
// is shown but not kept: opening this menu, or the window coming back online, asks the SDK again.
// Keyboard: Enter/Space/ArrowDown on the trigger opens; Up/Down/Home/End move and skip blocked rows; Enter/Space or
// ArrowRight on a connected agent opens its models; ArrowLeft/Backspace returns focus to the agent list; ArrowRight on
// the model list switches tabs; Esc closes and refocuses the trigger; Tab closes; a click outside closes.
import { restoreFocus } from './composer-focus';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { EffortOption, ModelOption } from '../../../core/types/adapter';
import type { AgentMark as Mark } from '../../../core/types/agent';
import type { AgentView } from '../../../core/types/task-view';
import { t, type CopyKey } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import { Button } from '../../design-system/Button';
import { AgentMark, LucideIcon } from '../../design-system/icons';
import { useLocale } from '../labeo/hooks';
import { agentReady } from './agent-ready';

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

/** One agent's models for the grouped menu. */
export interface AgentModelGroup { readonly agentId: string; readonly name: string; readonly mark: Mark; readonly models: readonly ModelOption[] }

/** Model lists for the agents passed in (same per-window cache as useAgentModels). Callers pass only agents that should be fetched. */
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

/** Collapsed list stays within the capped card: 5 model rows + "Show more models". Default, Auto and the selected model stay. */
const SHORT_MODELS = 5;
function shortModels(main: readonly ModelOption[], keep: string | null): readonly ModelOption[] {
  if (main.length <= SHORT_MODELS) return main;
  const pin = (m: ModelOption) => m.id === null || m.id?.toLowerCase() === 'auto' || m.label.trim().toLowerCase() === 'auto' || (keep !== null && m.id === keep);
  const pins = main.filter(pin);
  const room = Math.max(0, SHORT_MODELS - pins.length);
  const front = new Set([...pins, ...main.filter((m) => !pin(m)).slice(0, room)]);
  return main.filter((m) => front.has(m));
}

/** What the composer will run with. agentId is always a concrete agent. */
export interface ModelChoice { readonly agentId: string; readonly model: string | null; readonly effort: string | null }

const AGENT_MENU_W = 188;
const MODEL_PANE_W = 220;
const MODEL_MENU_MARGIN = 8;

/** Keep a `preferredWidth` menu whose default right edge is `anchorRight` inside the window, `margin` px from each side. */
export function placeModelMenu(anchorRight: number, preferredWidth: number, viewW: number, margin = MODEL_MENU_MARGIN): { left: number; width: number } {
  const width = Math.min(preferredWidth, Math.max(0, viewW - margin * 2));
  let left = anchorRight - width;
  if (left + width > viewW - margin) left = viewW - margin - width;
  if (left < margin) left = margin;
  return { left, width };
}

type Row = { readonly kind: 'agent'; readonly key: string; readonly agentId: string; readonly label: string; readonly mark: Mark; readonly ready: boolean };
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

export function ModelMenu({ agents, value, onChange, picks, disabled = false, lockedHint, testId = 'model-menu' }: {
  /** Every agent to list. Disconnected ones stay visible and blocked; callers still pick a connected agent as the value. */
  agents: readonly AgentView[];
  value: ModelChoice;
  onChange: (next: ModelChoice) => void;
  /** Each agent's own model + effort, shown on its row (absent: derived from `value`). */
  picks?: AgentPicks | undefined;
  disabled?: boolean;
  /** The trigger's tooltip while `disabled` (why the model can't change now). */
  lockedHint?: string | undefined;
  testId?: string;
}) {
  const locale = useLocale();
  const L = (k: CopyKey, p: Record<string, string> = {}) => t(k, p, locale);
  const readyOf = (a: AgentView) => agentReady(a).ok || a.id === value.agentId;
  const fetchAgents = agents.filter(readyOf);
  const groups = useAgentModelGroups(fetchAgents);
  const groupOf = (id: string) => groups.find((g) => g.agentId === id);
  const modelsOf = (id: string) => groupOf(id)?.models ?? agents.find((a) => a.id === id)?.models ?? DEFAULT;

  /** The model + effort an agent row stands for: the live pick for the chosen agent, else its own pick. */
  const pickFor = (agentId: string): { model: string | null; effort: string | null } => {
    if (value.agentId === agentId) return { model: value.model, effort: value.effort };
    const p = picks?.[agentId];
    return { model: p?.model ?? null, effort: p?.effort ?? null };
  };
  const labelOf = (agentId: string, model: string | null) => {
    if (!model) return L('ws.defaultModel');
    const m = modelsOf(agentId).find((x) => x.id === model);
    return m ? catalogName(m.label, m.description).label : model;
  };
  const effortsFor = (agentId: string): readonly EffortOption[] => effortsOf(modelsOf(agentId), pickFor(agentId).model);
  const rowValue = (agentId: string) => {
    const p = pickFor(agentId);
    if (!p.model) return '';
    const m = labelOf(agentId, p.model);
    const e = effortsFor(agentId).find((x) => x.id === p.effort);
    return e ? `${m} · ${e.label}` : m;
  };

  const rows: Row[] = [...agents.filter(readyOf), ...agents.filter((a) => !readyOf(a))].map((a): Row => ({
    kind: 'agent', key: a.id, agentId: a.id, label: a.displayName, mark: a.mark, ready: readyOf(a),
  }));
  const isSel = (r: Row) => r.agentId === value.agentId;
  const firstReady = () => { const i = rows.findIndex((r) => r.ready); return i >= 0 ? i : 0; };
  const stepReady = (from: number, dir: 1 | -1) => {
    if (rows.length === 0) return 0;
    let i = from;
    for (let n = 0; n < rows.length; n++) {
      i = (i + dir + rows.length) % rows.length;
      if (rows[i]?.ready) return i;
    }
    return from;
  };

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pageFor, setPageFor] = useState<string | null>(null);
  const [tabPick, setTab] = useState<Tab>(lastTab);
  const [subActive, setSubActive] = useState(0);
  /** Agents whose full model list is expanded; only while the menu is open. */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const collapsedH = useRef(0);
  const subList = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const baseId = useId();

  const pageGroup = pageFor ? (groupOf(pageFor) ?? { agentId: pageFor, name: agents.find((a) => a.id === pageFor)?.displayName ?? pageFor, mark: agents.find((a) => a.id === pageFor)?.mark ?? 'generic', models: modelsOf(pageFor) }) : undefined;
  const pagePick = pageFor ? pickFor(pageFor) : null;
  const pageEfforts = pageFor ? effortsFor(pageFor) : [];
  // The agent says this model has no effort setting: the Effort tab is disabled and the Model tab shows instead.
  const effortOff = !!pageFor && !!pagePick && modelsOf(pageFor).find((m) => m.id === pagePick.model)?.effortUnsupported === true;
  const tab: Tab = effortOff ? 'model' : tabPick;
  const pageEffortSel = pageEfforts.find((e) => e.id === pagePick?.effort) ?? null;
  const modelRows = (agentId: string): SubRow[] => {
    const all = modelsOf(agentId);
    const keep = pickFor(agentId).model;
    const main = shortModels(splitModels(all, keep).main, keep);
    const front = new Set(main);
    const hidden = all.some((m) => !front.has(m));
    const row = (m: ModelOption): SubRow => {
      const raw = m.id === null ? L('ws.defaultModel') : m.label;
      const shown = catalogName(raw, m.description);
      return { key: m.id === null ? '__default' : `model:${m.id}`, id: m.id, label: shown.label, detail: shown.detail };
    };
    if (!hidden) return all.map(row);
    return expanded.has(agentId)
      ? [...all.map(row), { key: '__fewer', id: null, label: L('ws.showFewerModels'), toggle: 'fewer' }]
      : [...main.map(row), { key: '__more', id: null, label: L('ws.showMoreModels'), toggle: 'more' }];
  };
  const pageRows: SubRow[] = !pageFor ? [] : tab === 'model'
    ? modelRows(pageFor)
    : pageEfforts.length === 0 ? [] : [{ key: '__default', id: null, label: L('ws.defaultEffort') }, ...pageEfforts.map((e) => ({ key: `effort:${e.id}`, id: e.id, label: e.label, hint: hintOf(e.id) }))];
  const pageSel = (r: SubRow) => (r.toggle ? false : tab === 'model' ? value.agentId === pageFor && r.id === value.model : r.id === (pageEffortSel?.id ?? null));

  const show = () => { retryProvisional(); const s = rows.findIndex(isSel); setActive(s >= 0 && rows[s]?.ready ? s : firstReady()); setPageFor(null); setOpen(true); };
  const close = (refocus: boolean) => { setOpen(false); setPageFor(null); setExpanded(new Set()); collapsedH.current = 0; if (refocus) restoreFocus(trigger.current); };
  const openPage = (agentId: string) => {
    const row = rows.find((r) => r.agentId === agentId);
    if (!row?.ready) return;
    if (pageFor !== agentId) setTab(lastTab);
    setPageFor(agentId);
    setTimeout(() => subList.current?.focus({ preventScroll: true }), 0);
  };
  const focusAgents = () => { menu.current?.focus(); };
  const switchTab = (next: Tab) => { if (next === 'effort' && effortOff) return; lastTab = next; setTab(next); };

  const choose = (i: number) => {
    const r = rows[i];
    if (!r?.ready) return;
    openPage(r.agentId);
  };
  const choosePage = (i: number) => {
    const r = pageRows[i];
    if (!r || !pageFor || !pagePick) return;
    if (r.toggle) { // expand / collapse in place; the menu stays open and focus stays in the list
      const next = new Set(expanded);
      if (r.toggle === 'more') next.add(pageFor); else next.delete(pageFor);
      setExpanded(next);
      subList.current?.focus({ preventScroll: true });
      return;
    }
    if (tab === 'model') {
      if (pageFor !== value.agentId || r.id !== value.model) onChange({ agentId: pageFor, model: r.id, effort: null });
    } else if (pageFor === value.agentId) {
      if (r.id !== (pageEffortSel?.id ?? null)) onChange({ ...value, effort: r.id });
    } else onChange({ agentId: pageFor, model: pagePick.model, effort: r.id }); // effort for another agent: switch to it
    close(true);
  };

  useEffect(() => { if (open && !pageFor) menu.current?.focus(); }, [open, pageFor]);
  useEffect(() => { if (pageFor) { const s = pageRows.findIndex(pageSel); setSubActive(s >= 0 ? s : 0); } }, [pageFor, tab]); // eslint-disable-line react-hooks/exhaustive-deps
  // Bring the selected item into view once, when the model page opens or its tab changes; never on hover or re-render.
  useEffect(() => {
    if (!pageFor) return;
    const id = requestAnimationFrame(() => subList.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }));
    return () => cancelAnimationFrame(id);
  }, [pageFor, tab]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const node = e.target as Node;
      if (!root.current?.contains(node) && !menu.current?.contains(node)) close(false);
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
      case 'ArrowDown': e.preventDefault(); setActive((i) => stepReady(i, 1)); break;
      case 'ArrowUp': e.preventDefault(); setActive((i) => stepReady(i, -1)); break;
      case 'Home': e.preventDefault(); setActive(firstReady()); break;
      case 'End': { e.preventDefault(); const last = [...rows].map((r, i) => r.ready ? i : -1).filter((i) => i >= 0).at(-1); setActive(last ?? 0); break; }
      case 'ArrowRight': { const r = rows[active]; if (r?.ready) { e.preventDefault(); openPage(r.agentId); } break; }
      case 'Enter': case ' ': e.preventDefault(); choose(active); break;
      // stopPropagation: Esc closes only the menu, not the surrounding view.
      case 'Escape': e.preventDefault(); e.stopPropagation(); close(true); break;
      case 'Tab': close(false); break;
    }
  };
  const sn = pageRows.length;
  const onPageKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    switch (e.key) {
      case 'ArrowLeft': case 'Backspace': e.preventDefault(); focusAgents(); break;
      case 'Escape': e.preventDefault(); close(true); break;
      case 'ArrowRight': e.preventDefault(); switchTab(tab === 'model' ? 'effort' : 'model'); break;
      case 'ArrowDown': e.preventDefault(); if (sn) setSubActive((i) => (i + 1) % sn); break;
      case 'ArrowUp': e.preventDefault(); if (sn) setSubActive((i) => (i - 1 + sn) % sn); break;
      case 'Home': e.preventDefault(); setSubActive(0); break;
      case 'End': e.preventDefault(); setSubActive(Math.max(0, sn - 1)); break;
      case 'Enter': case ' ': e.preventDefault(); choosePage(subActive); break;
      case 'Tab': close(false); break;
    }
  };

  const triggerText = (() => {
    const id = value.agentId;
    const m = value.model ? labelOf(id, value.model) : groupOf(id) ? L('ws.agentDefaultModel', { agent: groupOf(id)!.name }) : L('ws.defaultModel');
    const e = effortsFor(id).find((x) => x.id === value.effort);
    return e ? `${m} · ${e.label}` : m;
  })();
  const triggerMark: Mark = groupOf(value.agentId)?.mark ?? agents.find((a) => a.id === value.agentId)?.mark ?? 'generic';
  const optId = (i: number) => `${baseId}-opt-${i}`;
  const subId = (i: number) => `${baseId}-sub-${i}`;

  const tabBtn = (id: Tab, label: string, icon: 'boxes' | 'gauge', off = false) => (
    // aria-disabled, not disabled: a disabled button gets no hover, so its tooltip would never show.
    <button
      type="button" role="tab" aria-label={label} aria-selected={tab === id} aria-disabled={off || undefined} tabIndex={-1} className={`seg-tab${tab === id ? ' is-on' : ''}`}
      title={off ? L('ws.effortUnavailable') : label}
      onMouseDown={(e) => e.preventDefault() /* keep focus on the list */} onClick={() => { if (off) return; switchTab(id); subList.current?.focus({ preventScroll: true }); }} data-testid={`${testId}-tab-${id}`}
    ><LucideIcon name={icon} size={14} strokeWidth={1.75} /></button>
  );

  const [opensUp, setOpensUp] = useState(true);
  useLayoutEffect(() => {
    if (!open || !menu.current || !trigger.current) return;
    const m = menu.current.getBoundingClientRect(); const t = trigger.current.getBoundingClientRect();
    const up = m.height === 0 && t.height === 0 ? true : m.bottom <= t.top + 1;
    if (up !== opensUp) setOpensUp(up);
  });
  // Keep the card inside the window (8px side margins) on open, page change, and resize.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const el = menu.current; const btn = trigger.current;
      if (!el || !btn) return;
      const viewW = window.innerWidth || 1280;
      const tr = btn.getBoundingClientRect();
      const maxOuter = Math.max(0, viewW - MODEL_MENU_MARGIN * 2);
      const preferred = pageFor ? AGENT_MENU_W + MODEL_PANE_W : AGENT_MENU_W;
      el.style.minWidth = '0px';
      el.style.width = `${Math.min(preferred, maxOuter)}px`;
      let outer = el.getBoundingClientRect().width || el.offsetWidth || Math.min(preferred, maxOuter);
      if (outer > maxOuter && maxOuter > 0) {
        const setW = parseFloat(el.style.width) || preferred;
        el.style.width = `${Math.max(0, setW - (outer - maxOuter))}px`;
        outer = el.getBoundingClientRect().width || el.offsetWidth || maxOuter;
      }
      const placed = placeModelMenu(tr.right, outer, viewW);
      // Show more must not grow the card: keep the collapsed details height and scroll the list.
      if (pageFor && expanded.has(pageFor) && collapsedH.current) el.style.maxHeight = `${collapsedH.current}px`;
      else {
        el.style.maxHeight = '';
        if (pageFor && !expanded.has(pageFor)) collapsedH.current = el.offsetHeight;
      }
      const h = el.offsetHeight || el.getBoundingClientRect().height;
      el.style.position = 'fixed';
      el.style.left = `${placed.left}px`;
      el.style.top = `${tr.top - 6 - h}px`;
      el.style.right = 'auto';
      el.style.bottom = 'auto';
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, pageFor, tab, expanded]);
  return (
    <div className="agent-picker" ref={root}>
      <Button
        ref={trigger} variant="ghost" size="sm" className="agent-picker-trigger" disabled={disabled}
        aria-haspopup="menu" aria-expanded={open} aria-label={`${L('ws.model')}: ${triggerText}`} title={disabled && lockedHint ? lockedHint : L('ws.model')}
        onClick={() => (open ? close(false) : show())} onKeyDown={onTriggerKey}
        data-testid={testId} data-agent={value.agentId} data-value={value.model ?? ''} data-effort={value.effort ?? ''}
      >
        <AgentMark mark={triggerMark} size={13} />
        <span className="agent-picker-name">{triggerText}</span>
        <LucideIcon name="chevronDown" size={12} className="agent-picker-chevron" />
      </Button>
      {open ? createPortal(
        <div
          ref={menu} role="menu" tabIndex={-1} aria-label={pageGroup ? L('ws.agentModels', { agent: pageGroup.name }) : L('ws.model')}
          aria-activedescendant={pageFor ? undefined : optId(active)} onKeyDown={onMenuKey}
          className={`agent-picker-menu model-menu${pageFor ? ' is-split' : ''}${pageFor && expanded.has(pageFor) ? ' is-capped' : ''}`} data-opens={opensUp ? 'up' : 'down'} data-testid={`${testId}-menu`}
        >
          <div className="model-menu-pane model-menu-agents">
            <div className="model-menu-list">
              {rows.map((r, i) => {
                const sel = isSel(r);
                return (
                  <div
                    key={r.key} id={optId(i)}
                    role="menuitem"
                    aria-disabled={!r.ready || undefined}
                    aria-haspopup={r.ready ? 'menu' : undefined}
                    className={`agent-picker-option${i === active && r.ready ? ' is-active' : ''}${sel ? ' is-selected' : ''}${r.ready ? '' : ' is-disabled'}`}
                    onMouseMove={() => { if (r.ready && i !== active) setActive(i); }}
                    onMouseDown={(e) => e.preventDefault() /* keep focus on the menu */}
                    onClick={() => choose(i)}
                    title={!r.ready ? L('ws.notConnected') : r.agentId !== value.agentId ? L('ws.otherAgentHint') : undefined}
                    data-testid={`${testId}-agent-${r.agentId}`}
                  >
                    <AgentMark mark={r.mark} size={14} />
                    <span className="agent-picker-option-name">{r.label}</span>
                    {sel ? <span className="sel-dot" aria-hidden="true" /> : null}
                    {r.ready && rowValue(r.agentId)
                      ? <span className="agent-picker-reason" data-testid={`${testId}-agent-${r.agentId}-value`}>{rowValue(r.agentId)}</span>
                      : null}
                    {r.ready ? <LucideIcon name="chevronRight" size={12} className="agent-picker-chevron" /> : null}
                  </div>
                );
              })}
            </div>
          </div>
          {pageFor && pageGroup ? (
            <div className="model-menu-pane model-menu-models" data-testid={`${testId}-sub`} data-agent={pageFor}>
              <div className="model-menu-head">
                <AgentMark mark={pageGroup.mark} size={14} />
                <span className="model-menu-head-name">{pageGroup.name}</span>
                <div className="seg" role="tablist" aria-label={L('ws.agentModels', { agent: pageGroup.name })}>
                  {tabBtn('model', L('ws.model'), 'boxes')}
                  {tabBtn('effort', L('ws.effort'), 'gauge', effortOff)}
                </div>
              </div>
              <div
                ref={subList} role="listbox" tabIndex={-1} aria-label={tab === 'model' ? L('ws.model') : L('ws.effort')}
                aria-activedescendant={sn ? subId(subActive) : undefined} onKeyDown={onPageKey} className="model-menu-list" data-testid={`${testId}-sub-list`} data-agent={pageFor}
              >
                {tab === 'effort' && pageEfforts.length === 0
                  ? <p className="model-menu-empty" data-testid={`${testId}-no-effort`}>{L('ws.noEffort')}</p>
                  : pageRows.map((r, i) => {
                      const sel = pageSel(r);
                      return (
                        <div
                          key={r.key} id={subId(i)} role="option" aria-selected={sel}
                          className={`agent-picker-option${i === subActive ? ' is-active' : ''}${sel ? ' is-selected' : ''}${r.detail ? ' has-detail' : ''}`}
                          onMouseMove={() => { if (i !== subActive) setSubActive(i); }}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => choosePage(i)} data-testid={r.toggle ? `${testId}-show-${r.toggle}` : `${testId}-sub-option-${r.id ?? 'default'}`}
                          data-toggle={r.toggle}
                        >
                          {r.toggle ? <LucideIcon name="chevronDown" size={14} className={`agent-picker-chevron${r.toggle === 'fewer' ? ' is-open' : ''}`} /> : null}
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
            </div>
          ) : null}
        </div>,
        document.body,
      ) : null}
    </div>
  );
}
