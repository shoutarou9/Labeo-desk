// Small pure helpers for the chat dropdown and the app shell: Ctrl+J order, a compact age, a project's monogram.
// No React, no DOM: unit-tested in model.test.ts.
import type { TaskSummary } from '../../../core/types/task-view';

/** The next task that needs the user after `current`, in the given order, wrapping around (Ctrl+J). */
export function nextNeedingYou(order: readonly TaskSummary[], current: string | null): TaskSummary | null {
  const need = order.filter((x) => x.needsYou);
  if (need.length === 0) return null;
  const i = order.findIndex((x) => x.id === current);
  return need.find((x) => order.indexOf(x) > i) ?? need[0]!;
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

/** A project's one- or two-letter monogram. */
export function monogram(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
  if (words.length === 0) return '?';
  return (words.length > 1 ? words[0]![0]! + words[1]![0]! : words[0]!.slice(0, 2)).toUpperCase();
}
