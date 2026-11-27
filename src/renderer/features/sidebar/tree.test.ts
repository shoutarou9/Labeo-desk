// The project tree model: grouping, migration of standalone chats, status roll-up, ordering and search.
import { describe, expect, it } from 'vitest';
import type { TaskSummary } from '../../../core/types/task-view';
import type { LabeoChatSummary } from '../../../core/types/labeo-chat';
import { buildTree, chatOfThread, threadStatus } from './tree';

const T0 = Date.parse('2026-11-24T10:00:00Z');
const iso = (ms: number) => new Date(T0 + ms).toISOString() as never;
const task = (id: string, over: Partial<TaskSummary> = {}): TaskSummary => ({
  id, title: id, projectId: 'p1', projectName: 'demo', agentId: 'a', agentName: 'Claude Code', agentMark: 'claude', status: 'done', group: 'done',
  lastActivityAt: iso(0), createdAt: iso(0), unread: false, needsYou: false, pinned: false, snoozedUntil: null, settledAt: null, ...over,
} as never);
const chat = (id: string, kids: string[], over: Partial<LabeoChatSummary> = {}): LabeoChatSummary => ({ id, projectId: 'p1' as never, title: id, updatedAt: iso(0), childTaskIds: kids as never, needsYou: false, ...over });
const P = [{ id: 'p1', name: 'demo' }, { id: 'p2', name: 'blog' }] as never;

describe('buildTree', () => {
  it('groups chats under projects (in project order); standalone tasks become one-thread chats; children are not duplicated', () => {
    const tree = buildTree(P, [task('k'), task('s', { lastActivityAt: iso(5000) }), task('b', { projectId: 'p2' as never })], [chat('L', ['k'])]);
    expect(tree.map((p) => [p.id, p.chats.map((c) => `${c.kind}:${c.id}`)])).toEqual([['p1', ['agent:s', 'labeo:L']], ['p2', ['agent:b']]]);
    expect(tree[0]!.chats[0]!.threads.map((t) => t.task.id)).toEqual(['s']);
  });

  it('rolls status up: running from any thread; waiting counts; a needs-you Labeo chat counts once', () => {
    const tasks = [task('r', { group: 'running', status: 'running' }), task('w', { needsYou: true }), task('d')];
    const tree = buildTree(P, tasks, [chat('L', ['r', 'w']), chat('M', [], { needsYou: true })]);
    const L = tree[0]!.chats.find((c) => c.id === 'L')!;
    expect([L.running, L.waiting]).toEqual([true, 1]);
    expect(tree[0]!.chats.find((c) => c.id === 'M')!.waiting).toBe(1);
    expect(tree[0]!.chats.find((c) => c.id === 'd')!.running).toBe(false);
    expect([tree[0]!.running, tree[0]!.waiting]).toEqual([true, 2]);
    expect([tree[1]!.running, tree[1]!.waiting]).toEqual([false, 0]);
  });

  it('a Labeo chat sorts by its newest thread activity; search matches thread titles and agents', () => {
    const tree = buildTree(P, [task('k', { lastActivityAt: iso(9000), agentName: 'Cursor' }), task('s', { lastActivityAt: iso(5000) })], [chat('L', ['k'])]);
    expect(tree[0]!.chats.map((c) => c.id)).toEqual(['L', 's']);
    expect(buildTree(P, [task('k', { agentName: 'Cursor' }), task('s')], [chat('L', ['k'])], 'cursor')[0]!.chats.map((c) => c.id)).toEqual(['L']);
  });

  it('threadStatus and chatOfThread', () => {
    expect(threadStatus(task('x', { status: 'queued' }))).toBe('running');
    expect(threadStatus(task('x', { needsYou: true, group: 'running' }))).toBe('waiting');
    expect(threadStatus(task('x'))).toBeNull();
    const tree = buildTree(P, [task('k')], [chat('L', ['k'])]);
    expect(chatOfThread(tree, 'k')?.chat.id).toBe('L');
    expect(chatOfThread(tree, 'nope')).toBeNull();
  });
});
