// The sidebar model (Rev 16): sections, auto-unsettle on new activity, snooze wake-up, search, Ctrl+J order, presets.
import { describe, expect, it } from 'vitest';
import type { TaskSummary } from '../../../core/types/task-view';
import { ago, buildModel, byProject, indicatorOf, monogram, nextNeedingYou, sectionOf, snoozeUntil } from './model';

const NOW = Date.parse('2026-11-20T12:00:00.000Z');
const iso = (msFromNow: number) => new Date(NOW + msFromNow).toISOString();
const task = (id: string, over: Partial<TaskSummary> = {}): TaskSummary => ({
  id: id as never, title: `Task ${id}`, projectId: 'p1' as never, projectName: 'shop', agentId: 'a' as never, agentName: 'Claude Code', agentMark: 'claude',
  status: 'running', group: 'running', lastActivityAt: iso(-60_000) as never, createdAt: iso(-3_600_000) as never, unread: false, needsYou: false,
  pinned: false, snoozedUntil: null, settledAt: null, ...over,
} as TaskSummary);

describe('sections', () => {
  it('snoozed beats pinned, pinned beats settled; a settled task comes back with new activity', () => {
    expect(sectionOf(task('a'), NOW)).toBe('active');
    expect(sectionOf(task('a', { pinned: true, settledAt: iso(0) as never }), NOW)).toBe('pinned');
    expect(sectionOf(task('a', { pinned: true, snoozedUntil: iso(60_000) as never }), NOW)).toBe('snoozed');
    expect(sectionOf(task('a', { settledAt: iso(0) as never }), NOW)).toBe('settled');
    // Activity after it was settled: back in Active, without anyone clearing settledAt.
    expect(sectionOf(task('a', { settledAt: iso(-120_000) as never, lastActivityAt: iso(-60_000) as never }), NOW)).toBe('active');
  });

  it('a snoozed task comes back when its time has passed', () => {
    const x = task('a', { snoozedUntil: iso(30_000) as never });
    expect(sectionOf(x, NOW)).toBe('snoozed');
    expect(sectionOf(x, NOW + 31_000)).toBe('active');
  });

  it('newest activity first in each section; search matches title, project, agent and status label', () => {
    const tasks = [task('old', { lastActivityAt: iso(-900_000) as never }), task('new'), task('failed', { group: 'failed', status: 'failed' }), task('needs', { needsYou: true, status: 'needs-decision', group: 'needs-decision' })];
    expect(buildModel(tasks, NOW).active.map((x) => x.id)).toEqual(['new', 'failed', 'needs', 'old']);
    expect(buildModel(tasks, NOW, 'failed').active.map((x) => x.id)).toEqual(['failed']);
    expect(buildModel(tasks, NOW, 'needs you').active.map((x) => x.id)).toEqual(['needs']);
    expect(buildModel(tasks, NOW, 'claude shop').active).toHaveLength(4);
    expect(buildModel(tasks, NOW, '', 'p2').active).toHaveLength(0);
  });

  it('groups active tasks by project; indicators', () => {
    const groups = byProject([task('a'), task('b', { projectId: 'p2' as never, projectName: 'blog' }), task('c')]);
    expect(groups.map((g) => [g.projectName, g.tasks.length])).toEqual([['shop', 2], ['blog', 1]]);
    expect(indicatorOf(task('a', { needsYou: true, group: 'failed' }))).toBe('needs');
    expect(indicatorOf(task('a', { group: 'failed', status: 'failed' }))).toBe('failed');
    expect(indicatorOf(task('a'))).toBe('working');
    expect(indicatorOf(task('a', { group: 'done', status: 'done' }))).toBeNull();
  });

  it('Ctrl+J goes to the next task that needs you, in sidebar order, and wraps', () => {
    const order = [task('a', { needsYou: true }), task('b'), task('c', { needsYou: true })];
    expect(nextNeedingYou(order, null)?.id).toBe('a');
    expect(nextNeedingYou(order, 'a')?.id).toBe('c');
    expect(nextNeedingYou(order, 'c')?.id).toBe('a');
    expect(nextNeedingYou([task('x')], null)).toBeNull();
  });
});

describe('snooze presets (local time)', () => {
  it('1 hour, tomorrow 9:00, next Monday 9:00 (a Monday goes a week on)', () => {
    const fri = new Date(2026, 10, 20, 18, 30); // Friday
    expect(snoozeUntil('hour', fri).getTime() - fri.getTime()).toBe(3_600_000);
    const tomorrow = snoozeUntil('tomorrow', fri);
    expect([tomorrow.getDate(), tomorrow.getHours(), tomorrow.getMinutes()]).toEqual([21, 9, 0]);
    const monday = snoozeUntil('monday', fri);
    expect([monday.getDay(), monday.getDate(), monday.getHours()]).toEqual([1, 23, 9]);
    const mon = new Date(2026, 10, 23, 8, 0);
    expect(snoozeUntil('monday', mon).getDate()).toBe(30);
  });

  it('age and monogram', () => {
    expect(ago(iso(-5_000), NOW)).toBe('5s');
    expect(ago(iso(-3 * 3_600_000), NOW)).toBe('3h');
    expect(ago(iso(-30 * 86_400_000), NOW)).toBe('4w');
    expect(monogram('shop')).toBe('SH');
    expect(monogram('labeo e2e repo')).toBe('LE');
    expect(monogram('ラベオ')).toBe('ラベ');
  });
});

describe('elapsed', () => {
  it('0s → 59s → 1m → 1h', async () => {
    const { elapsed } = await import('./model');
    const t0 = Date.parse('2026-01-01T00:00:00Z');
    expect([0, 59_000, 60_000, 3_599_000, 3_600_000, 7_300_000].map((d) => elapsed('2026-01-01T00:00:00Z', t0 + d))).toEqual(['0s', '59s', '1m', '59m', '1h', '2h']);
  });
});
