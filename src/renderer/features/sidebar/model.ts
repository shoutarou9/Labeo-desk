// The sidebar's model (Rev 16), pure: which section each task is in, the visible order, and the snooze times.
// No React, no DOM: unit-tested in model.test.ts.
import type { TaskSummary } from '../../../core/types/task-view';
import { t } from '../../../shared/copy/catalogue';

export type Section = 'pinned' | 'active' | 'snoozed' | 'settled';
export type Indicator = 'needs' | 'failed' | 'working' | 'review' | null;

/** Rows shown in Snoozed and Settled before "Show N more". */
export const RECENT = 5;

const time = (iso: string | null) => (iso ? Date.parse(iso) : Number.NaN);

export const isSnoozed = (x: TaskSummary, now: number) => x.snoozedUntil !== null && time(x.snoozedUntil) > now;
/** Settled until activity comes in after the moment it was settled. */
export const isSettled = (x: TaskSummary) => x.settledAt !== null && time(x.settledAt) >= time(x.lastActivityAt);

/** Snoozed beats pinned (an explicit "not now"); pinned beats settled. */
export function sectionOf(x: TaskSummary, now: number): Section {
  if (isSnoozed(x, now)) return 'snoozed';
  if (x.pinned) return 'pinned';
  if (isSettled(x)) return 'settled';
  return 'active';
}

export function indicatorOf(x: TaskSummary): Indicator {
  if (x.needsYou) return 'needs';
  if (x.group === 'failed') return 'failed';
  if (x.group === 'running' || x.status === 'queued') return 'working';
  if (x.status === 'review') return 'review';
  return null;
}

/** Search matches title, project, agent and the status label ("failed", "needs your answer"). */
export function matches(x: TaskSummary, query: string, projectId: string): boolean {
  if (projectId !== 'all' && x.projectId !== projectId) return false;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = [x.title, x.projectName, x.agentName, t(`status.${x.status}`), t(`group.${x.group}`), x.needsYou ? t('tasks.needsYou') : ''].join(' ').toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}

export interface SidebarModel {
  readonly pinned: readonly TaskSummary[];
  readonly active: readonly TaskSummary[];
  readonly snoozed: readonly TaskSummary[];
  readonly settled: readonly TaskSummary[];
}

const newestFirst = (a: TaskSummary, b: TaskSummary) => time(b.lastActivityAt) - time(a.lastActivityAt);

export function buildModel(tasks: readonly TaskSummary[], now: number, query = '', projectId = 'all'): SidebarModel {
  const m: Record<Section, TaskSummary[]> = { pinned: [], active: [], snoozed: [], settled: [] };
  for (const x of tasks) if (matches(x, query, projectId)) m[sectionOf(x, now)].push(x);
  for (const k of Object.keys(m) as Section[]) m[k].sort(newestFirst);
  return m;
}

/** Active tasks per project, in the order projects first appear (newest activity first). */
export function byProject(active: readonly TaskSummary[]): { projectId: string; projectName: string; tasks: TaskSummary[] }[] {
  const groups = new Map<string, { projectId: string; projectName: string; tasks: TaskSummary[] }>();
  for (const x of active) {
    const g = groups.get(x.projectId) ?? { projectId: x.projectId, projectName: x.projectName, tasks: [] };
    g.tasks.push(x);
    groups.set(x.projectId, g);
  }
  return [...groups.values()];
}

/** The next task that needs the user after `current`, in sidebar order, wrapping around (Ctrl+J). */
export function nextNeedingYou(order: readonly TaskSummary[], current: string | null): TaskSummary | null {
  const need = order.filter((x) => x.needsYou);
  if (need.length === 0) return null;
  const i = order.findIndex((x) => x.id === current);
  return need.find((x) => order.indexOf(x) > i) ?? need[0]!;
}

/** The three snooze presets, in local time: 1 hour, tomorrow 9:00, next Monday 9:00 (a week on, on a Monday). */
export function snoozeUntil(preset: 'hour' | 'tomorrow' | 'monday', now: Date): Date {
  if (preset === 'hour') return new Date(now.getTime() + 3_600_000);
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0, 0);
  if (preset === 'tomorrow') d.setDate(d.getDate() + 1);
  else d.setDate(d.getDate() + (((8 - d.getDay()) % 7) || 7));
  return d;
}

/** Compact age: 12s, 5m, 3h, 2d, 6w. */
export function ago(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 14) return `${Math.floor(s / 86400)}d`;
  return `${Math.floor(s / (86400 * 7))}w`;
}

/** Elapsed time of a running thread: 0s … 59s, then 1m … 59m, then 1h, 2h … */
export function elapsed(since: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}

/** When a snoozed task comes back, short: "14:30", "Tue 9:00", "Dec 3". */
export function wakeLabel(iso: string, now: Date): string {
  const d = new Date(iso);
  const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === now.toDateString()) return hm;
  if (d.getTime() - now.getTime() < 6 * 86_400_000) return `${d.toLocaleDateString('en', { weekday: 'short' })} ${hm}`;
  return d.toLocaleDateString('en', { month: 'short', day: 'numeric' });
}

/** A project's one- or two-letter monogram. */
export function monogram(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
  if (words.length === 0) return '?';
  return (words.length > 1 ? words[0]![0]! + words[1]![0]! : words[0]!.slice(0, 2)).toUpperCase();
}
