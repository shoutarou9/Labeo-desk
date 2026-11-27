// @vitest-environment happy-dom
// M7 in the renderer: the inbox (mark as read, open a task), unread emphasis on chat rows, no unread badge on the
// Inbox item, and in-app navigation landing on a task's decision.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { NotificationRecord } from '../../../core/types/notification';
import type { TaskDetail, TaskSummary } from '../../../core/types/task-view';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { Inbox } from './Inbox';
import { Sidebar } from '../sidebar/Sidebar';
import { App } from '../../App';

let api: FakeApi;
beforeEach(() => { api = installFakeApi(); });
afterEach(() => cleanup());
const AT = new Date().toISOString();

const note = (id: string, over: Partial<NotificationRecord> = {}): NotificationRecord => ({
  id: id as never, sourceKey: `event:${id}`, taskId: 't1' as never, kind: 'decision', subject: { kind: 'recovered' }, title: 'Login page needs you', body: 'Wants to run: npm test',
  copyKey: 'notify.command@1', focus: 'decision', createdAt: AT as never, readAt: null, ...over,
});
const summary = (id: string, group: TaskSummary['group']): TaskSummary => ({
  id: id as never, title: `Task ${id}`, projectId: 'p1' as never, projectName: 'shop', agentId: 'a1' as never, agentName: 'Claude Code', agentMark: 'claude', status: 'review', group, lastActivityAt: AT as never,
  createdAt: AT as never, unread: true, needsYou: false, pinned: false, snoozedUntil: null, settledAt: null,
});

describe('inbox', () => {
  it('lists notifications with their redacted line; mark one, or all, as read; a click opens the task at its decision', async () => {
    let list = [note('n1'), note('n2', { kind: 'done', title: 'Login page is ready to review', body: 'Review the changes, then merge.', focus: 'result', readAt: AT as never })];
    api.respond('notifications:list', () => list);
    api.respond('notifications:mark-read', (r) => { list = list.map((n) => (r.ids === null || r.ids.includes(n.id) ? { ...n, readAt: AT as never } : n)); return true; });
    const opened: [string, string][] = [];
    render(<Inbox onOpen={(id, f) => opened.push([id, f])} />);
    const items = await screen.findAllByTestId('inbox-item');
    expect(items.map((i) => i.getAttribute('data-unread'))).toEqual(['true', 'false']);
    expect(items[0]?.textContent).toContain('Wants to run: npm test');
    expect(screen.getByTestId('inbox-unread')?.textContent).toContain('1 unread');
    fireEvent.click(within(items[0]!).getByTestId('mark-read'));
    await waitFor(() => expect(screen.getAllByTestId('inbox-item')[0]?.getAttribute('data-unread')).toBe('false'));
    expect(api.calls.filter((c) => c.channel === 'notifications:mark-read').map((c) => c.req)).toEqual([{ ids: ['n1'] }]);
    fireEvent.click(within(screen.getAllByTestId('inbox-item')[1]!).getAllByRole('button')[0]!);
    expect(opened).toEqual([['t1', 'result']]);
    expect((screen.getByTestId('mark-all-read') as HTMLInputElement).disabled).toBe(true);
  });

  it('empty state', async () => {
    api.respond('notifications:list', []);
    render(<Inbox onOpen={() => {}} />);
    expect((await screen.findByTestId('inbox-empty')).textContent).toContain('You’re all caught up.');
  });
});

describe('unread state in the sidebar', () => {
  it('unread chats are emphasised in the tree (no count badges); the Inbox item has no unread badge', () => {
    const settled = { ...summary('c', 'done'), status: 'done' as const, settledAt: AT as never };
    render(<Sidebar tasks={{ state: 'ready', value: [summary('a', 'needs-decision'), summary('b', 'needs-decision'), settled] }} projects={[{ id: 'p1', name: 'shop' } as never]}
      unreadByTask={{ a: 2, b: 1 }} selectedId={null} current="other" prefs={{ theme: 'dark', groupByProject: false, sidebarWidth: 288, sidebarCollapsed: false, closedSections: [], lastProjectId: null }}
      setPrefs={() => {}} now={Date.now()} query="" setQuery={() => {}} projectFilter="all" setProjectFilter={() => {}} pickerOpen={false} setPickerOpen={() => {}} currentProject="p1"
      onOpen={() => {}} onNew={() => {}} onHome={() => {}} onInbox={() => {}} onSettings={() => {}} onReload={() => {}} onCollapse={() => {}} />);
    expect(screen.queryByTestId('unread-count')).toBeNull();
    // Single-agent chats show no agents label, so the chat row itself carries the emphasis.
    expect(screen.queryByTestId('tree-agents-toggle')).toBeNull();
    const unread = screen.getAllByTestId('tree-chat').filter((r) => r.closest('.task-row')!.classList.contains('unread')).map((r) => r.dataset.id).sort();
    expect(unread).toEqual(['a', 'b', 'c']);
    expect(screen.getByTestId('nav-inbox').textContent).toBe('Inbox');
    expect(screen.queryByTestId('nav-inbox-unread')).toBeNull();
  });
});

describe('navigation and counts in the app', () => {
  it('opens the task with its decision in focus; unread counts never show a badge on the Inbox item', async () => {
    const detail = {
      summary: { ...summary('t1', 'needs-decision'), needsYou: true }, task: { id: 't1', projectId: 'p1', title: 'Login page', instruction: 'x', agentId: 'a1', state: { status: 'needs-decision', since: AT, decisionId: 'd1', decisionKind: 'permission', waitingRunId: 'r1', workspaceId: 'w1' }, runIds: [] },
      runs: [], decisions: [{ id: 'd1', taskId: 't1', origin: { kind: 'agent-live', runId: 'r1', token: 'x' }, prompt: { kind: 'permission', action: { type: 'run-command', command: 'npm test', cwd: '.' }, agentRationale: null }, explanation: null, status: { state: 'open' }, createdAt: AT }],
      workspace: null, changeSet: null, liveRunId: 'r1', controls: { start: false, stop: true, cancel: true, retry: false, followUp: false, merge: false, discard: false, keepBranch: false, openFolder: false }, gitBranch: null, checkpoints: [],
    } as unknown as TaskDetail;
    api.respond('projects:list', [{ id: 'p1', name: 'shop', folderGrants: [] } as never]);
    api.respond('agents:list', []);
    api.respond('tasks:list', [detail.summary]);
    api.respond('tasks:get', detail);
    api.respond('tasks:activity', []);
    api.respond('ui:prefs', { theme: 'light', groupByProject: false, sidebarWidth: 300, sidebarCollapsed: false, closedSections: [], lastProjectId: 'p1' });
    api.respond('notifications:counts', { unread: 2, unreadByTask: { t1: 2 }, tasksNeedingYou: 1 });
    render(<App />);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light')); // the saved theme applies
    expect(await screen.findByTestId('chat-draft')).toBeTruthy();
    expect(screen.queryByTestId('nav-inbox-unread')).toBeNull();
    act(() => api.pushNavigate({ taskId: 't1', focus: 'decision' }));
    await screen.findByTestId('task-detail');
    await waitFor(() => expect(screen.getAllByTestId('tree-chat')[0]?.closest('.task-row')?.classList.contains('selected')).toBe(true)); // its row is selected
    await waitFor(() => expect(screen.getByTestId('decisions')?.getAttribute('data-focused')).toBe('true'));
    expect(document.activeElement).toBe(screen.getByTestId('decisions'));
    act(() => api.pushCounts({ unread: 0, unreadByTask: {}, tasksNeedingYou: 0 }));
    act(() => api.pushNavigate({ taskId: null, focus: 'inbox' }));
    expect(await screen.findByTestId('inbox')).toBeTruthy();
  });
});

describe('a finished run', () => {
  it('shows no Inbox badge: the result is listed in the Inbox, the Inbox item stays a plain link', async () => {
    const done = { ...summary('t1', 'done'), title: 'Login page' };
    api.respond('projects:list', [{ id: 'p1', name: 'shop', folderGrants: [] } as never]);
    api.respond('agents:list', []);
    api.respond('tasks:list', [done]);
    api.respond('tasks:activity', []);
    api.respond('ui:prefs', { theme: 'light', groupByProject: false, sidebarWidth: 300, sidebarCollapsed: false, closedSections: [], lastProjectId: 'p1' });
    api.respond('notifications:counts', { unread: 0, unreadByTask: {}, tasksNeedingYou: 0 });
    api.respond('notifications:list', [note('n1', { kind: 'done', subject: { kind: 'done', result: 'changes' }, title: 'Login page is ready to review', body: 'Review the changes, then merge.', focus: 'result' })]);
    render(<App />);
    await screen.findByTestId('nav-inbox');
    // Main pushes the new counts when the run finishes (one unread notification).
    act(() => api.pushCounts({ unread: 1, unreadByTask: { t1: 1 }, tasksNeedingYou: 0 }));
    expect(screen.queryByTestId('nav-inbox-unread')).toBeNull();
    expect(screen.getByTestId('nav-inbox').querySelector('.count')).toBeNull();
    fireEvent.click(screen.getByTestId('nav-inbox'));
    const items = await screen.findAllByTestId('inbox-item');
    expect(items[0]?.textContent).toContain('Login page is ready to review');
    // The renderer bridge has no way to raise a desktop notification.
    expect(Object.keys(window.labeo).filter((k) => /toast|desktop|osnotif/i.test(k))).toEqual([]);
  });
});
