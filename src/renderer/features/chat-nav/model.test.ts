// Ctrl+J order, compact ages and monograms.
import { describe, expect, it } from 'vitest';
import type { TaskSummary } from '../../../core/types/task-view';
import { ago, monogram, nextNeedingYou } from './model';

const NOW = Date.parse('2026-11-20T12:00:00.000Z');
const iso = (msFromNow: number) => new Date(NOW + msFromNow).toISOString();
const task = (id: string, over: Partial<TaskSummary> = {}): TaskSummary => ({
  id: id as never, title: `Task ${id}`, projectId: 'p1' as never, projectName: 'shop', agentId: 'a' as never, agentName: 'Claude Code', agentMark: 'claude',
  status: 'running', group: 'running', lastActivityAt: iso(-60_000) as never, createdAt: iso(-3_600_000) as never, unread: false, needsYou: false,
  pinned: false, snoozedUntil: null, settledAt: null, ...over,
} as TaskSummary);

describe('chat-nav model', () => {
  it('Ctrl+J goes to the next task that needs you, in order, and wraps', () => {
    const order = [task('a', { needsYou: true }), task('b'), task('c', { needsYou: true })];
    expect(nextNeedingYou(order, null)?.id).toBe('a');
    expect(nextNeedingYou(order, 'a')?.id).toBe('c');
    expect(nextNeedingYou(order, 'c')?.id).toBe('a');
    expect(nextNeedingYou([task('x')], null)).toBeNull();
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
