// @vitest-environment happy-dom
// The workspace: folders and their chats on the left (click a chat to open it), the chat filling the rest
// (project / chat dropdown, Ctrl+B), and the title bar gear.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { TaskDetail } from '../core/types/task-view';
import { installFakeApi, type FakeApi } from './fake-api.test-util';
import { App } from './App';

let api: FakeApi;
beforeEach(() => { localStorage.clear(); api = installFakeApi(); });
afterEach(() => cleanup());

const T1 = '2026-11-24T10:00:00.000Z';
const T2 = '2026-11-25T10:00:00.000Z';
function chat(): TaskDetail {
  const summary = { id: 't1', title: 'Add a flag', projectId: 'p1', projectName: 'shop', agentId: 'a1', agentName: 'Claude Code', agentMark: 'claude', status: 'review', group: 'waiting', lastActivityAt: T1, createdAt: T1, unread: false, needsYou: false, pinned: false, snoozedUntil: null, settledAt: null };
  return {
    summary,
    task: { id: 't1', projectId: 'p1', title: 'Add a flag', instruction: 'Add a flag.', agentId: 'a1', state: { status: 'review', since: T1, workspaceId: 'w1' }, runIds: ['r1'] },
    runs: [{ id: 'r1', sequence: 1, purpose: 'first', status: 'succeeded', since: T1, usage: null, failure: null }],
    decisions: [], workspace: { path: 'C:\\shop', branch: null, baseBranch: 'main', released: false }, liveRunId: null, gitBranch: null,
    controls: { start: false, stop: false, cancel: true, retry: false, followUp: true, openFolder: true },
  } as unknown as TaskDetail;
}

const PROJECTS = [
  { id: 'p1', name: 'shop', repoRoot: 'C:\\shop', folderGrants: [] },
  { id: 'p2', name: 'blog', repoRoot: 'C:\\blog', folderGrants: [] },
];

async function boot(opts: { chatHidden?: boolean; labeo?: unknown[]; agents?: unknown[]; openProjectIds?: readonly string[] } = {}) {
  const d = chat();
  api.respond('projects:list', PROJECTS as never);
  api.respond('agents:list', (opts.agents ?? []) as never);
  api.respond('tasks:list', () => [d.summary]);
  api.respond('tasks:get', () => d);
  api.respond('tasks:activity', []);
  api.respond('labeo:list', (opts.labeo ?? []) as never);
  api.respond('ui:prefs', {
    theme: 'dark', chatWidth: 380, chatHidden: opts.chatHidden ?? false, lastProjectId: 'p1',
    ...(opts.openProjectIds ? { openProjectIds: opts.openProjectIds } : {}),
  });
  api.respond('notifications:counts', { unread: 0, unreadByTask: {}, tasksNeedingYou: 0 });
  render(<App />);
  await screen.findByTestId('chat-draft');
}
async function openChat() {
  await boot();
  act(() => api.pushNavigate({ taskId: 't1', focus: null } as never));
  await screen.findByTestId('task-detail');
}

describe('layout', () => {
  it('puts the app name on the rail, settings at the bottom, and the chat on the right', async () => {
    await boot();
    expect(screen.queryByTestId('window-chrome')).toBeNull();
    expect(screen.queryByTestId('sidebar')).toBeNull();
    const ws = screen.getByTestId('workspace');
    expect([...ws.children].map((el) => el.getAttribute('data-testid'))).toEqual(['ai-rail', 'chat-stack']);
    expect(within(screen.getByTestId('chat-stack')).getByTestId('chat-sidebar')).toBeTruthy();
    const rail = screen.getByTestId('ai-rail');
    expect(within(rail).getByTestId('nav-home').textContent).toContain('Labeo Desk');
    expect(rail.lastElementChild?.contains(within(rail).getByTestId('nav-settings'))).toBe(true);
    expect(within(screen.getByTestId('chat-sidebar')).getByTestId('chat-draft')).toBeTruthy();
    fireEvent.click(screen.getByTestId('nav-settings'));
    expect(await screen.findByTestId('settings')).toBeTruthy();
    expect(screen.queryByTestId('workspace')).toBeNull(); // Settings takes the whole window
    fireEvent.click(screen.getByTestId('settings-back'));
    expect(await screen.findByTestId('workspace')).toBeTruthy();
  });

  it('lists the open folder’s chats, newest first, and New chat starts one there', async () => {
    const labeo = [{ id: 'L1', projectId: 'p1', title: 'Landing page', updatedAt: T2, childTaskIds: [], needsYou: true }];
    await boot({ labeo });
    const rail = screen.getByTestId('ai-rail');
    expect(within(rail).queryByTestId('ai-rail-labeo')).toBeNull();
    expect((await within(rail).findByTestId('ai-rail-file-name')).textContent).toBe('shop');
    expect(within(rail).getByTestId('ai-rail-new').textContent).toContain('New chat');
    const chats = await within(rail).findAllByTestId('ai-rail-chat');
    expect(chats.map((el) => el.getAttribute('data-id'))).toEqual(['L1', 't1']);
    expect(within(chats[0]!).getByTestId('dot-waiting')).toBeTruthy();
    expect(chats[1]!.textContent).toContain('Add a flag');

    fireEvent.click(chats[1]!);
    await screen.findByTestId('task-detail');
    expect(within(rail).getAllByTestId('ai-rail-chat')[1]?.getAttribute('aria-current')).toBe('true');
    expect(within(rail).getAllByTestId('ai-rail-chat')[0]?.getAttribute('aria-current')).toBeNull();
    expect(screen.getByTestId('chat-switch-title').textContent).toBe('Add a flag');

    fireEvent.click(within(rail).getByTestId('ai-rail-new'));
    expect(await screen.findByTestId('labeo-chat')).toBeTruthy();
    expect(screen.getByTestId('chat-switch').textContent).toContain('shop');
  });

  it('the header button and Ctrl+` open and hide the terminal; the session stays mounted', async () => {
    await boot();
    expect(screen.queryByTestId('terminal-panel')).toBeNull();
    fireEvent.click(screen.getByTestId('terminal-toggle'));
    expect(screen.getByTestId('terminal-panel').hidden).toBe(false);
    expect(screen.getByTestId('terminal-folder').textContent).toBe('shop');
    fireEvent.keyDown(window, { key: '`', code: 'Backquote', ctrlKey: true });
    expect(screen.getByTestId('terminal-panel').hidden).toBe(true);
    fireEvent.click(screen.getByTestId('terminal-toggle'));
    expect(screen.getByTestId('terminal-panel').hidden).toBe(false);
    fireEvent.click(screen.getByTestId('terminal-close'));
    expect(screen.getByTestId('terminal-panel').hidden).toBe(true);
  });

  it('Ctrl+B hides and shows the chat; it stays mounted; the choice is saved', async () => {
    await openChat();
    const side = screen.getByTestId('chat-sidebar');
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(side.hidden).toBe(true);
    expect(screen.getByTestId('task-detail')).toBeTruthy();
    await waitFor(() => expect(api.calls.filter((c) => c.channel === 'ui:set-prefs').at(-1)?.req).toMatchObject({ chatHidden: true }));
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(side.hidden).toBe(false);
  });

  it('Open folder adds any folder on this PC, one after another, and a click switches to it', async () => {
    const ready = { availability: { status: 'ready' }, auth: { mode: 'api-key' }, models: [] };
    await boot({
      agents: [
        { id: 'a1', displayName: 'Claude Code', mark: 'claude', ...ready },
        { id: 'cursor', displayName: 'Cursor', mark: 'cursor', ...ready },
      ],
    });
    const rail = screen.getByTestId('ai-rail');
    const openFolder = within(rail).getByTestId('open-folder');
    expect(openFolder.getAttribute('aria-label')).toBe('Open folder');
    expect(openFolder.textContent).toContain('Open folder');
    expect(openFolder.closest('.ai-rail-files')).toBeTruthy();
    const notes = { id: 'p3', name: 'notes', repoRoot: 'D:\\notes', folderGrants: [] };
    api.respond('projects:list', () => [...PROJECTS, notes] as never);
    api.respond('projects:pick-folder', 'D:\\notes');
    api.respond('projects:add', { ok: true, value: notes } as never);
    fireEvent.click(openFolder);
    await waitFor(() => expect(within(rail).getAllByTestId('ai-rail-file-name').map((el) => el.textContent)).toEqual(['shop', 'notes']));
    const folders = within(rail).getAllByTestId('ai-rail-folder');
    expect(folders).toHaveLength(2);
    expect(within(folders[1]!).getByTestId('ai-rail-file-name').closest('button')?.getAttribute('aria-expanded')).toBe('true');
    expect(within(folders[0]!).getByTestId('ai-rail-file-name').closest('button')?.getAttribute('aria-expanded')).toBe('false');
    expect(within(folders[0]!).getByTestId('ai-rail-chats').hasAttribute('inert')).toBe(true);
    expect(within(folders[1]!).getByTestId('ai-rail-file-name').closest('button')?.getAttribute('aria-current')).toBe('true');
    await waitFor(() => expect(api.calls.filter((c) => c.channel === 'ui:set-prefs').at(-1)?.req).toMatchObject({ openProjectIds: ['p1', 'p3'], lastProjectId: 'p3' }));

    api.respond('projects:pick-folder', 'D:\\blog');
    api.respond('projects:add', { ok: false, error: { kind: 'already-added', projectId: 'p2' } } as never);
    fireEvent.click(within(rail).getByTestId('open-folder'));
    await waitFor(() => expect(within(rail).getAllByTestId('ai-rail-file-name').map((el) => el.textContent)).toEqual(['shop', 'notes', 'blog']));
    fireEvent.click(within(rail).getAllByTestId('ai-rail-file-name')[0]!.closest('button')!);
    await waitFor(() => expect(screen.getByTestId('chat-switch').textContent).toContain('shop'));
    expect(within(rail).getAllByTestId('ai-rail-file-name')[0]!.closest('button')?.getAttribute('aria-current')).toBe('true');
  });

  it('closing a folder drops it from the rail and selects the neighbor, without removing the project', async () => {
    const ready = { availability: { status: 'ready' }, auth: { mode: 'api-key' }, models: [] };
    await boot({
      openProjectIds: ['p1', 'p2'],
      agents: [{ id: 'a1', displayName: 'Claude Code', mark: 'claude', ...ready }],
    });
    const rail = screen.getByTestId('ai-rail');
    const folders = await within(rail).findAllByTestId('ai-rail-folder');
    expect(folders).toHaveLength(2);
    fireEvent.click(within(folders[0]!).getByTestId('ai-rail-file-more'));
    fireEvent.click(await screen.findByTestId('menu-folder-remove'));
    await waitFor(() => expect(within(rail).getAllByTestId('ai-rail-file-name').map((el) => el.textContent)).toEqual(['blog']));
    expect(within(rail).getByTestId('ai-rail-file-name').closest('button')?.getAttribute('aria-current')).toBe('true');
    await waitFor(() => expect(api.calls.filter((c) => c.channel === 'ui:set-prefs').at(-1)?.req).toMatchObject({ openProjectIds: ['p2'], lastProjectId: 'p2' }));
    expect(screen.getByTestId('chat-switch').textContent).toContain('blog');
  });

  it('folders opened last time are still in the rail, with the active folder’s chats open', async () => {
    await boot({ openProjectIds: ['p1', 'p2'] });
    const names = await screen.findAllByTestId('ai-rail-file-name');
    expect(names.map((el) => el.textContent)).toEqual(['shop', 'blog']);
    const folders = screen.getAllByTestId('ai-rail-folder');
    expect(within(folders[0]!).getByTestId('ai-rail-file-name').closest('button')?.getAttribute('aria-expanded')).toBe('true');
    expect(within(folders[0]!).getByTestId('ai-rail-chat').getAttribute('data-id')).toBe('t1');
    expect(within(folders[1]!).getByTestId('ai-rail-file-name').closest('button')?.getAttribute('aria-expanded')).toBe('false');
    expect(within(folders[1]!).queryByTestId('ai-rail-chat')).toBeNull();
  });

  it('keeps a single folder open, and More reveals chats past the first five', async () => {
    const labeo = [
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `L${i}`, projectId: 'p1', title: `Chat ${i}`, updatedAt: new Date(Date.parse(T2) + i * 60_000).toISOString(), childTaskIds: [], needsYou: false,
      })),
      { id: 'B1', projectId: 'p2', title: 'Blog post', updatedAt: T2, childTaskIds: [], needsYou: false },
    ];
    await boot({ labeo, openProjectIds: ['p1', 'p2'] });
    const rail = screen.getByTestId('ai-rail');
    const folders = () => within(rail).getAllByTestId('ai-rail-folder');
    const expanded = (folder: HTMLElement) => within(folder).getByTestId('ai-rail-file-name').closest('button')?.getAttribute('aria-expanded');

    expect(within(folders()[0]!).getAllByTestId('ai-rail-chat').map((el) => el.getAttribute('data-id'))).toEqual(['L5', 'L4', 'L3', 'L2', 'L1']);
    fireEvent.click(within(folders()[0]!).getByTestId('ai-rail-more'));
    expect(within(folders()[0]!).queryByTestId('ai-rail-more')).toBeNull();
    expect(within(folders()[0]!).getAllByTestId('ai-rail-chat').map((el) => el.getAttribute('data-id'))).toEqual(['L5', 'L4', 'L3', 'L2', 'L1', 'L0', 't1']);

    fireEvent.click(within(folders()[0]!).getByTestId('ai-rail-file-name').closest('button')!);
    expect(expanded(folders()[0]!)).toBe('false');
    expect(within(folders()[0]!).getByTestId('ai-rail-chats').hasAttribute('inert')).toBe(true);
    expect(screen.getByTestId('chat-switch').textContent).toContain('shop');

    fireEvent.click(within(folders()[1]!).getByTestId('ai-rail-file-name').closest('button')!);
    await waitFor(() => expect(screen.getByTestId('chat-switch').textContent).toContain('blog'));
    expect(expanded(folders()[0]!)).toBe('false');
    expect(expanded(folders()[1]!)).toBe('true');
    expect(within(folders()[1]!).getByTestId('ai-rail-chat').getAttribute('data-id')).toBe('B1');

    fireEvent.click(screen.getByTestId('chat-switch'));
    fireEvent.click(within(screen.getAllByTestId('switch-project')[0]!).getAllByTestId('switch-chat')[0]!);
    await waitFor(() => expect(expanded(folders()[0]!)).toBe('true'));
    expect(expanded(folders()[1]!)).toBe('false');

    fireEvent.click(within(folders()[0]!).getByTestId('ai-rail-file-new'));
    await waitFor(() => expect(screen.getByTestId('chat-switch').textContent).toContain('shop'));
    expect(await screen.findByTestId('labeo-chat')).toBeTruthy();
    expect(expanded(folders()[0]!)).toBe('true');
    expect(expanded(folders()[1]!)).toBe('false');

    fireEvent.click(screen.getByTestId('chat-switch'));
    fireEvent.click(within(screen.getAllByTestId('switch-project')[1]!).getByTestId('switch-chat'));
    await screen.findByTestId('labeo-chat');
    await waitFor(() => expect(expanded(folders()[1]!)).toBe('true'));
    expect(expanded(folders()[0]!)).toBe('false');
    expect(within(folders()[1]!).getByTestId('ai-rail-chat').getAttribute('aria-current')).toBe('true');
  });
});

describe('chat dropdown', () => {
  const labeo = [{ id: 'L1', projectId: 'p1', title: 'Landing page', updatedAt: T2, childTaskIds: [], needsYou: true }];

  it('shows the project and chat; lists projects with their chats (newest first, amber dot), New chat and Add project', async () => {
    await boot({ labeo });
    expect(screen.getByTestId('chat-switch').textContent).toContain('shop');
    expect(screen.getByTestId('chat-switch-title').textContent).toBe('New chat');
    fireEvent.click(screen.getByTestId('chat-switch'));
    const menu = screen.getByTestId('chat-switch-menu');
    expect(within(menu).getAllByTestId('switch-project').map((p) => p.getAttribute('data-project'))).toEqual(['p1', 'p2']);
    const rows = within(within(menu).getAllByTestId('switch-project')[0]!).getAllByTestId('switch-chat');
    expect(rows.map((r) => r.getAttribute('data-id'))).toEqual(['L1', 't1']);
    expect(within(rows[0]!).getByTestId('dot-waiting')).toBeTruthy();
    expect(within(menu).getByTestId('switch-add-project')).toBeTruthy();
    fireEvent.click(rows[1]!);
    await screen.findByTestId('task-detail');
    expect(screen.queryByTestId('chat-switch-menu')).toBeNull();
    expect(screen.getByTestId('chat-switch-title').textContent).toBe('Add a flag');
  });

  it('New chat in another project opens a Labeo chat there; Add project opens the folder picker (no Settings page); Esc closes', async () => {
    await boot();
    fireEvent.click(screen.getByTestId('chat-switch'));
    fireEvent.click(within(screen.getAllByTestId('switch-project')[1]!).getByTestId('switch-new'));
    expect(await screen.findByTestId('labeo-chat')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('chat-switch').textContent).toContain('blog'));
    fireEvent.click(screen.getByTestId('chat-switch'));
    fireEvent.keyDown(screen.getByTestId('chat-switch-menu'), { key: 'Escape' });
    expect(screen.queryByTestId('chat-switch-menu')).toBeNull();
    fireEvent.click(screen.getByTestId('chat-switch'));
    fireEvent.click(screen.getByTestId('switch-add-project'));
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'projects:pick-folder')).toBe(true));
    expect(screen.queryByTestId('settings')).toBeNull();
  });

  it('the search field filters projects and chats by title as you type; Esc clears it, then closes', async () => {
    await boot({ labeo });
    fireEvent.click(screen.getByTestId('chat-switch'));
    const field = screen.getByTestId('switch-search') as HTMLInputElement;
    expect(field.placeholder).toBe('Search chats');
    fireEvent.change(field, { target: { value: 'land' } });
    expect(screen.getAllByTestId('switch-chat').map((r) => r.getAttribute('data-id'))).toEqual(['L1']);
    expect(screen.getAllByTestId('switch-project').map((p) => p.getAttribute('data-project'))).toEqual(['p1']);
    expect(screen.queryByTestId('switch-new')).toBeNull(); // a search lists matches only
    fireEvent.change(field, { target: { value: 'blog' } }); // a project name keeps all its chats (none here)
    expect(screen.getAllByTestId('switch-project').map((p) => p.getAttribute('data-project'))).toEqual(['p2']);
    fireEvent.change(field, { target: { value: 'zzz' } });
    expect(screen.getByTestId('switch-no-match').textContent).toBe('No chats match.');
    expect(screen.queryAllByTestId('switch-project')).toEqual([]);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(field.value).toBe('');
    expect(screen.getAllByTestId('switch-chat')).toHaveLength(2);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByTestId('chat-switch-menu')).toBeNull();
  });

  it('Ctrl+K opens the dropdown with the search focused (showing a hidden chat); Enter opens the first match', async () => {
    await boot({ labeo, chatHidden: true });
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const field = await screen.findByTestId('switch-search');
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(screen.getByTestId('chat-sidebar').hidden).toBe(false);
    fireEvent.change(field, { target: { value: 'flag' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await screen.findByTestId('task-detail');
    expect(screen.queryByTestId('chat-switch-menu')).toBeNull();
  });

  it('opens a chat with no folder, and keeps that project out of the rail, the list, and prefs', async () => {
    api.respond('projects:list', [] as never);
    api.respond('agents:list', [] as never);
    api.respond('tasks:list', []);
    api.respond('tasks:activity', []);
    api.respond('labeo:list', [] as never);
    api.respond('ui:prefs', { theme: 'dark', chatWidth: 380, chatHidden: false, lastProjectId: null });
    api.respond('notifications:counts', { unread: 0, unreadByTask: {}, tasksNeedingYou: 0 });
    api.respond('projects:chats', { id: 'loose', name: 'chats', repoRoot: 'C:\\Labeo\\chats', loose: true, folderGrants: [] } as never);
    render(<App />);
    expect(await screen.findByTestId('chat-draft')).toBeTruthy();
    expect(screen.queryByTestId('board-empty')).toBeNull();
    expect(screen.queryByTestId('ai-rail-folder')).toBeNull();
    expect(screen.getByTestId('chat-switch').textContent).toContain('No folder');
    expect(screen.getByTestId('draft-project-name').textContent).toBe('No folder');
    fireEvent.click(screen.getByTestId('chat-switch'));
    expect(screen.queryByTestId('switch-project')).toBeNull();
    expect(api.calls.filter((c) => c.channel === 'ui:set-prefs').some((c) => JSON.stringify(c.req).includes('loose'))).toBe(false);
  });

  it('leaves Loading when the first projects:chats fails, then opens the chat after a retry', async () => {
    api.respond('projects:list', [] as never);
    api.respond('agents:list', [] as never);
    api.respond('tasks:list', []);
    api.respond('tasks:activity', []);
    api.respond('labeo:list', [] as never);
    api.respond('ui:prefs', { theme: 'dark', chatWidth: 380, chatHidden: false, lastProjectId: null });
    api.respond('notifications:counts', { unread: 0, unreadByTask: {}, tasksNeedingYou: 0 });
    let chats = 0;
    api.respond('projects:chats', () => {
      chats += 1;
      if (chats === 1) throw new Error('no db');
      return { id: 'loose', name: 'chats', repoRoot: 'C:\\Labeo\\chats', loose: true, folderGrants: [] } as never;
    });
    render(<App />);
    expect((await screen.findByTestId('home')).textContent).toMatch(/Loading/);
    expect(await screen.findByTestId('chat-draft', {}, { timeout: 5000 })).toBeTruthy();
    expect(chats).toBe(2);
    expect(screen.queryByTestId('home')).toBeNull();
  });

  it('does not register the chats project when a folder is already open', async () => {
    await boot();
    expect(api.calls.some((c) => c.channel === 'projects:chats')).toBe(false);
    expect(screen.queryByTestId('board-empty')).toBeNull();
  });

  it('closing the last folder returns to a chat, not the empty board', async () => {
    await boot();
    api.respond('projects:chats', { id: 'loose', name: 'chats', repoRoot: 'C:\\Labeo\\chats', loose: true, folderGrants: [] } as never);
    fireEvent.click(screen.getByTestId('ai-rail-file-more'));
    fireEvent.click(await screen.findByTestId('menu-folder-remove'));
    await waitFor(() => expect(screen.getByTestId('draft-project-name').textContent).toBe('No folder'));
    expect(screen.queryByTestId('board-empty')).toBeNull();
    expect(screen.queryByTestId('ai-rail-folder')).toBeNull();
    expect(screen.getByTestId('chat-switch').textContent).toContain('No folder');
  });

  it('renames a chat in place', async () => {
    await boot({ labeo });
    fireEvent.click(screen.getByTestId('chat-switch'));
    fireEvent.click(screen.getAllByTestId('switch-row-more')[0]!);
    fireEvent.click(await screen.findByTestId('menu-rename'));
    const input = screen.getByTestId('rename-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Hero section' } });
    fireEvent.submit(input.form!);
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'labeo:rename')?.req).toEqual({ chatId: 'L1', title: 'Hero section' }));
  });
});
