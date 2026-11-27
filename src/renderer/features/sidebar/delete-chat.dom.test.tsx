// @vitest-environment happy-dom
// Deleting chats from the sidebar ("..." on hover, right-click, Delete key) and from the chat header: one confirm
// dialog (Cancel focused; Esc cancels), tasks:delete, the row disappears and the selection moves on.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TaskDetail, TaskSummary } from '../../../core/types/task-view';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { App } from '../../App';

let api: FakeApi;
beforeEach(() => { api = installFakeApi(); });
afterEach(() => cleanup());

const AT = (m: number) => `2026-11-24T10:0${m}:00.000Z`;
const summary = (id: string, m: number, status = 'review'): TaskSummary => ({
  id, title: `Chat ${id}`, projectId: 'p1', projectName: 'shop', agentId: 'claude', agentName: 'Claude Code', agentMark: 'claude', status,
  group: status === 'running' ? 'running' : 'waiting', lastActivityAt: AT(m), createdAt: AT(m), unread: false, needsYou: false, pinned: false, snoozedUntil: null, settledAt: null,
} as unknown as TaskSummary);
const detail = (s: TaskSummary): TaskDetail => ({
  summary: s, task: { id: s.id, projectId: 'p1', title: s.title, instruction: 'hai', agentId: 'claude', state: { status: s.status, since: AT(0), workspaceId: 'w' }, runIds: [] },
  runs: [], decisions: [], workspace: null, liveRunId: null, gitBranch: null, models: [{ id: null, label: 'Default' }],
  controls: { start: false, stop: false, cancel: true, retry: false, followUp: true, openFolder: false },
} as unknown as TaskDetail);

function boot(initial: TaskSummary[]) {
  let list = [...initial];
  api.respond('projects:list', [{ id: 'p1', name: 'shop', repoRoot: 'C:\\shop', folderGrants: [] } as never]);
  api.respond('agents:list', []);
  api.respond('agents:models', [] as never);
  api.respond('tasks:list', () => list);
  api.respond('tasks:get', (r) => { const s = list.find((x) => x.id === r.taskId); return s ? detail(s) : null; });
  api.respond('tasks:activity', []);
  api.respond('ui:prefs', { theme: 'dark', groupByProject: false, sidebarWidth: 300, sidebarCollapsed: false, closedSections: [], lastProjectId: 'p1' });
  api.respond('notifications:counts', { unread: 0, unreadByTask: {}, tasksNeedingYou: 0 });
  api.respond('tasks:delete', (r) => { list = list.filter((x) => x.id !== r.taskId); return true; });
  render(<App />);
}
// A loaded full-suite run can be slow; these waits only finish early, so the extra headroom costs nothing.
const SLOW = { timeout: 5000 };
// Standalone agent chats are migrated into the project tree as Level 2 chats (their agent is the only thread).
const rowIds = () => screen.queryAllByTestId('tree-chat').map((r) => r.getAttribute('data-id'));
const row = (id: string) => screen.getAllByTestId('tree-chat').find((r) => r.getAttribute('data-id') === id)!;
async function open(id: string) {
  // Open it the way a user does: click its sidebar row (once the app has settled on the folder's new-chat view).
  await screen.findByTestId('chat-draft', {}, SLOW);
  fireEvent.click(await waitFor(() => row(id), SLOW));
  await waitFor(() => expect(screen.getByTestId('task-detail')).toBeTruthy(), SLOW);
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(`Chat ${id}`), SLOW);
}

describe('delete chat', () => {
  it('row "..." → Delete → confirm: tasks:delete, the row goes, the next chat is selected', async () => {
    boot([summary('a', 3), summary('b', 2), summary('c', 1)]);
    await open('b');
    expect(rowIds()).toEqual(['a', 'b', 'c']);
    const more = row('b').parentElement!.querySelector<HTMLButtonElement>('[data-testid="row-more"]')!;
    expect(more).toBeTruthy();
    expect(row('b').parentElement!.querySelector('[data-testid="row-snooze"], [data-testid="row-settle"]')).toBeNull(); // one button only
    fireEvent.click(more);
    const del = screen.getByTestId('menu-delete');
    expect(del.className).toContain('danger');
    expect((del as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(del);

    const dialog = screen.getByTestId('delete-dialog');
    expect(dialog.textContent).toContain('Delete this chat?');
    expect(dialog.textContent).toContain('This removes the conversation from Labeo. Files in your project are not affected.');
    expect(document.activeElement).toBe(screen.getByTestId('delete-keep')); // Enter alone does not delete
    expect(screen.getByTestId('delete-keep').textContent).toBe('Cancel');
    fireEvent.click(screen.getByTestId('delete-confirm'));

    await waitFor(() => expect(api.calls.find((c) => c.channel === 'tasks:delete')?.req).toEqual({ taskId: 'b' }), SLOW);
    await waitFor(() => expect(rowIds()).toEqual(['a', 'c']), SLOW);
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Chat c'), SLOW); // the next one
    expect(screen.queryByTestId('delete-dialog')).toBeNull();
  });

  it('Delete key on a focused row and right-click open the same dialog; Esc cancels without deleting', async () => {
    boot([summary('a', 2), summary('b', 1)]);
    await screen.findAllByTestId('tree-chat');
    row('a').focus();
    fireEvent.keyDown(row('a'), { key: 'Delete' });
    expect(screen.getByTestId('delete-dialog')).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId('delete-dialog'), { key: 'Escape' });
    expect(screen.queryByTestId('delete-dialog')).toBeNull();
    fireEvent.contextMenu(row('b'));
    fireEvent.click(screen.getByTestId('menu-delete'));
    fireEvent.click(screen.getByTestId('delete-keep'));
    expect(api.calls.some((c) => c.channel === 'tasks:delete')).toBe(false);
    expect(rowIds()).toEqual(['a', 'b']);
  });

  it('header "..." → Delete chat; deleting the last chat shows New chat', async () => {
    boot([summary('only', 1, 'running')]);
    await open('only');
    fireEvent.click(screen.getByTestId('ctl-more'));
    fireEvent.click(screen.getByTestId('menu-delete-chat'));
    fireEvent.click(screen.getByTestId('delete-confirm'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'tasks:delete')?.req).toEqual({ taskId: 'only' }), SLOW);
    await waitFor(() => expect(screen.getByTestId('chat-draft')).toBeTruthy(), SLOW);
    await waitFor(() => expect(rowIds()).toEqual([]), SLOW);
  });
});
