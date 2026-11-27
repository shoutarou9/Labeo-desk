// @vitest-environment happy-dom
// The sidebar as a project tree in a DOM: projects (Level 1) → chats (Level 2, one row each; no nested agent rows);
// status dots instead of sections; migration of standalone agent chats; keyboard; row menu.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import type { TaskSummary, UiPreferences } from '../../../core/types/task-view';
import type { LabeoChatSummary } from '../../../core/types/labeo-chat';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { Sidebar, type SidebarProps } from './Sidebar';
import { t } from '../../../shared/copy/catalogue';

let api: FakeApi;
beforeEach(() => { api = installFakeApi(); });
afterEach(() => cleanup());

const NOW = Date.now();
const iso = (ms: number) => new Date(NOW + ms).toISOString() as never;
const task = (id: string, over: Partial<TaskSummary> = {}): TaskSummary => ({
  id: id as never, title: `Task ${id}`, projectId: 'p1' as never, projectName: 'demo', agentId: 'a' as never, agentName: 'Claude Code', agentMark: 'claude',
  status: 'done', group: 'done', lastActivityAt: iso(-60_000), createdAt: iso(-3_600_000), unread: false, needsYou: false, pinned: false, snoozedUntil: null, settledAt: null, ...over,
} as TaskSummary);
const chat = (id: string, kids: string[], over: Partial<LabeoChatSummary> = {}): LabeoChatSummary => ({
  id, projectId: 'p1' as never, title: `Chat ${id}`, updatedAt: iso(-30_000), childTaskIds: kids as never, needsYou: false, ...over,
});
const PROJECTS = [{ id: 'p1', name: 'demo', repoRoot: 'D:\\demo', folderGrants: [] }, { id: 'p2', name: 'blog', repoRoot: 'D:\\blog', folderGrants: [] }] as never;
const PREFS: UiPreferences = { theme: 'dark', groupByProject: false, sidebarWidth: 288, sidebarCollapsed: false, closedSections: [], lastProjectId: null };

function Harness(over: Partial<SidebarProps> & { log?: string[] }) {
  const [prefs, setPrefs] = useState(over.prefs ?? PREFS);
  const [query, setQuery] = useState('');
  const [picker, setPicker] = useState(false);
  const log = over.log ?? [];
  return (
    <Sidebar
      tasks={over.tasks ?? { state: 'ready', value: [] }} projects={over.projects ?? PROJECTS} unreadByTask={{}}
      selectedId={over.selectedId ?? null} current="other" prefs={prefs} setPrefs={(p) => setPrefs({ ...prefs, ...p })} now={NOW} query={query} setQuery={setQuery}
      pickerOpen={picker} setPickerOpen={setPicker} currentProject={over.currentProject ?? null}
      onOpen={(id) => log.push(`open:${id}`)} onNew={(p) => log.push(`new:${p}`)} onHome={() => {}} onInbox={() => {}} onSettings={(s) => log.push(`settings:${s ?? ''}`)}
      onReload={() => log.push('reload')} onCollapse={() => {}}
      labeo={over.labeo ?? []} selectedLabeoId={over.selectedLabeoId ?? null}
      onOpenLabeo={(id) => log.push(`labeo:${id}`)} onNewLabeo={(p) => log.push(`labeo-new:${p}`)}
    />
  );
}

const projectNode = (id: string) => screen.getAllByTestId('tree-project-node').find((n) => n.dataset.project === id)!;
const chatNode = (id: string) => screen.getAllByTestId('tree-chat-node').find((n) => n.dataset.id === id)!;

describe('tree structure', () => {
  it('bottom nav: Home, Inbox, Settings; no Overview (it lives in Settings)', () => {
    render(<Harness tasks={{ state: 'ready', value: [] }} />);
    expect(screen.queryByTestId('nav-overview')).toBeNull();
    expect(screen.queryByText('Overview')).toBeNull();
    expect(screen.getByTestId('nav-side-home')).toBeTruthy();
    expect(screen.getByTestId('nav-inbox')).toBeTruthy();
    expect(screen.getByTestId('nav-settings')).toBeTruthy();
  });

  it('projects → chats; no ACTIVE or LABEO sections, no "L" badge', () => {
    render(<Harness tasks={{ state: 'ready', value: [task('k1'), task('k2', { agentName: 'Cursor', agentMark: 'cursor' })] }} labeo={[chat('L1', ['k1', 'k2'])]} />);
    expect(screen.getAllByTestId('tree-project').map((b) => b.textContent)).toEqual(['demo', 'blog']);
    expect(screen.queryByTestId('sidebar-active')).toBeNull();
    expect(screen.queryByTestId('sidebar-labeo')).toBeNull();
    expect(screen.queryByTestId('labeo-root')).toBeNull();
    const c = within(projectNode('p1')).getByTestId('tree-chat');
    expect(c.querySelector('.row-title')!.textContent).toBe('Chat L1');
    expect(c.querySelector('.row-age')!.textContent).toBe('30s');
    expect(c.querySelector('.agent-mark, .labeo-avatar')).toBeNull();
  });


  it('a Labeo chat is one row: no nested agent rows and no "N agents" toggle; click opens the chat', () => {
    const log: string[] = [];
    render(<Harness log={log} tasks={{ state: 'ready', value: [task('k1', { title: 'Refactor' }), task('k2', { title: 'Fix CSS', agentName: 'Cursor', agentMark: 'cursor' })] }} labeo={[chat('L1', ['k1', 'k2'])]} />);
    expect(within(chatNode('L1')).queryByTestId('tree-threads')).toBeNull();
    expect(within(chatNode('L1')).queryByTestId('tree-agents-toggle')).toBeNull();
    expect(screen.queryAllByTestId('task-row')).toEqual([]);
    const row = within(chatNode('L1')).getByTestId('tree-chat');
    expect(row.getAttribute('aria-expanded')).toBeNull();
    // The agent sessions of the chat are not listed as chats of their own either.
    expect(screen.getAllByTestId('tree-chat').map((c) => c.dataset.id)).toEqual(['L1']);
    fireEvent.click(row);
    expect(log).toEqual(['labeo:L1']);
  });

  it('a project collapses on click; "+" starts a new chat in that project; the open chat\'s project stays expanded', () => {
    const log: string[] = [];
    const { unmount } = render(<Harness log={log} tasks={{ state: 'ready', value: [task('k1')] }} labeo={[chat('L1', ['k1'])]} />);
    fireEvent.click(within(projectNode('p1')).getByTestId('tree-project'));
    expect(within(projectNode('p1')).queryByTestId('tree-chat')).toBeNull();
    expect(within(projectNode('p1')).getByTestId('tree-project').getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(within(projectNode('p2')).getByTestId('tree-project-new'));
    expect(log).toContain('labeo-new:p2');
    unmount();
    render(<Harness tasks={{ state: 'ready', value: [task('k1')] }} labeo={[chat('L1', ['k1'])]} selectedLabeoId="L1" currentProject="p1" prefs={{ ...PREFS, closedSections: ['project:p1'] }} />);
    expect(within(projectNode('p1')).getByTestId('tree-chat')).toBeTruthy(); // opening a chat expands its project
    fireEvent.click(within(projectNode('p1')).getByTestId('tree-project')); // ...but it can still be collapsed
    expect(within(projectNode('p1')).queryByTestId('tree-chat')).toBeNull();
  });

  describe("project collapse (also the current project / the open chat's project)", () => {
    const setup = (prefs = PREFS) => {
      const log: string[] = [];
      render(<Harness log={log} currentProject="p1" prefs={prefs} labeo={[chat('L1', [], { title: '売り上げを100万円にする' })]} />);
      return log;
    };
    const proj = () => within(projectNode('p1')).getByTestId('tree-project');
    const chev = () => within(projectNode('p1')).getByTestId('tree-project-chev');

    it('row click and chevron click toggle; the chevron rotates; collapsed hides the chats', () => {
      setup();
      expect(chev().getAttribute('class')).toContain('open');
      fireEvent.click(chev());
      expect(proj().getAttribute('aria-expanded')).toBe('false');
      expect(chev().getAttribute('class')).not.toContain('open');
      expect(within(projectNode('p1')).queryByTestId('tree-chat')).toBeNull();
      fireEvent.click(proj().querySelector('.row-title')!); // clicking the name (anywhere on the row) toggles too
      expect(proj().getAttribute('aria-expanded')).toBe('true');
      expect(within(projectNode('p1')).getByTestId('tree-chat')).toBeTruthy();
    });

    it('the chevron sits left of the folder icon and name, inside the row hit area; nothing chevron-like on the right', () => {
      setup();
      const kids = [...proj().children];
      expect(kids[0]).toBe(chev());
      expect(kids[1]!.classList.contains('tree-icon')).toBe(true);
      expect(kids[2]!.classList.contains('row-title')).toBe(true);
      expect(kids.slice(3).every((k) => !k.classList.contains('tree-chev'))).toBe(true);
      expect(within(projectNode('p1')).getAllByTestId('tree-project-chev')).toHaveLength(1);
    });

    it('+ does not toggle', () => {
      const log = setup();
      fireEvent.click(within(projectNode('p1')).getByTestId('tree-project-new'));
      expect(log).toContain('labeo-new:p1');
      expect(proj().getAttribute('aria-expanded')).toBe('true');
    });

    it('shows no goal UI: no goal button, goal line, goal menu or Notes link, and never asks main for goals', async () => {
      setup();
      const node = projectNode('p1');
      expect(within(node).queryByTestId('tree-project-goal')).toBeNull();
      expect(within(node).queryByTestId('tree-project-goal-line')).toBeNull();
      expect(within(node).queryByTestId('tree-goal-text')).toBeNull();
      expect(screen.queryByTestId('nav-notes')).toBeNull();
      // The project row has no context menu any more (its only item edited the goal).
      fireEvent.contextMenu(proj());
      expect(screen.queryByTestId('row-menu')).toBeNull();
      await Promise.resolve();
      expect(api.calls.some((c) => c.channel.startsWith('goals:'))).toBe(false);
    });

    it('keyboard: ArrowLeft collapses, ArrowRight expands', () => {
      setup();
      proj().focus();
      fireEvent.keyDown(proj(), { key: 'ArrowLeft' });
      expect(proj().getAttribute('aria-expanded')).toBe('false');
      fireEvent.keyDown(proj(), { key: 'ArrowRight' });
      expect(proj().getAttribute('aria-expanded')).toBe('true');
    });

    it('starts collapsed from the persisted state', () => {
      setup({ ...PREFS, closedSections: ['project:p1'] });
      expect(proj().getAttribute('aria-expanded')).toBe('false');
    });

    it("the project's chats render inside it, in the indented group", () => {
      setup();
      const row = within(projectNode('p1')).getByTestId('tree-chat');
      expect(row.textContent).toContain('売り上げを100万円にする');
      expect(row.closest('ul.tree-chats')).toBeTruthy();
      expect(row.closest('[data-testid="tree-project-node"]')!.getAttribute('data-project')).toBe('p1');
    });
  });

  it("opening one of a chat's agent sessions shows no nested rows", () => {
    render(<Harness tasks={{ state: 'ready', value: [task('k1'), task('k2')] }} labeo={[chat('L1', ['k1', 'k2'])]} selectedId="k2" />);
    expect(within(chatNode('L1')).queryByTestId('tree-threads')).toBeNull();
    expect(screen.queryAllByTestId('task-row')).toEqual([]);
  });
});

describe('status dots (replace the ACTIVE list)', () => {
  it('running: spinning dot on the chat and its project; waiting: green dot + count; finished: nothing', () => {
    const tasks = [
      task('run', { status: 'running', group: 'running' }), task('ask', { status: 'needs-decision', group: 'needs-decision', needsYou: true }),
      task('ask2', { status: 'needs-decision', group: 'needs-decision', needsYou: true }), task('done'),
    ];
    render(<Harness tasks={{ state: 'ready', value: tasks }} labeo={[chat('L1', ['run', 'ask', 'ask2']), chat('L2', ['done'])]} />);
    const proj = within(projectNode('p1')).getByTestId('tree-project');
    expect(within(proj).getByTestId('dot-running')).toBeTruthy();
    expect(within(proj).getByTestId('waiting-count').textContent).toBe('2');
    const c1 = within(chatNode('L1')).getByTestId('tree-chat');
    expect(within(c1).getByTestId('dot-running')).toBeTruthy();
    expect(within(c1).getByTestId('dot-waiting')).toBeTruthy();
    expect(within(c1).getByTestId('waiting-count').textContent).toBe('2');
    const c2 = within(chatNode('L2')).getByTestId('tree-chat');
    expect(within(c2).queryByTestId('dot-running')).toBeNull();
    expect(within(c2).queryByTestId('dot-waiting')).toBeNull();
    // The other project has nothing running.
    expect(within(within(projectNode('p2')).getByTestId('tree-project')).queryByTestId('dot-running')).toBeNull();
  });
});

describe('migration: existing chats land in their project as Level 2 chats', () => {
  it('a standalone Claude / Cursor chat becomes a chat whose only thread is that agent; Labeo chats stay; nothing is lost', () => {
    const log: string[] = [];
    const tasks = [
      task('kid'), task('solo', { title: 'Plain Claude chat', lastActivityAt: iso(-10_000) }),
      task('cur', { title: 'Cursor chat', agentName: 'Cursor', agentMark: 'cursor', projectId: 'p2' as never, projectName: 'blog' }),
    ];
    render(<Harness log={log} tasks={{ state: 'ready', value: tasks }} labeo={[chat('L1', ['kid'])]} />);
    const inP1 = within(projectNode('p1')).getAllByTestId('tree-chat');
    expect(inP1.map((c) => [c.dataset.id, c.dataset.kind])).toEqual([['solo', 'agent'], ['L1', 'labeo']]);
    const inP2 = within(projectNode('p2')).getAllByTestId('tree-chat');
    expect(inP2.map((c) => c.querySelector('.row-title')!.textContent)).toEqual(['Cursor chat']);
    // A chat with a single agent shows no "agents" label (the chat row is that agent's chat).
    expect(within(chatNode('cur')).queryByTestId('tree-agents-toggle')).toBeNull();
    // The child of a Labeo chat is not listed again as its own chat.
    expect(screen.getAllByTestId('tree-chat').map((c) => c.dataset.id).sort()).toEqual(['L1', 'cur', 'solo']);
    fireEvent.click(inP1[0]!);
    expect(log).toEqual(['open:solo']);
  });
});

describe('keyboard', () => {
  it('Up / Down move; Right / Left expand / collapse a project and step out; Enter (a click) opens', () => {
    const log: string[] = [];
    render(<Harness log={log} tasks={{ state: 'ready', value: [task('k1')] }} labeo={[chat('L1', ['k1'])]} projects={[PROJECTS[0]] as never} />);
    const proj = screen.getByTestId('tree-project');
    proj.focus();
    fireEvent.keyDown(proj, { key: 'ArrowLeft' });
    expect(proj.getAttribute('aria-expanded')).toBe('false');
    fireEvent.keyDown(proj, { key: 'ArrowRight' });
    expect(proj.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(proj, { key: 'ArrowDown' });
    const c = screen.getByTestId('tree-chat');
    expect(document.activeElement).toBe(c);
    expect(c.getAttribute('aria-expanded')).toBeNull();
    // A chat row has nothing to expand: Right does nothing, Left steps out to the project.
    fireEvent.keyDown(c, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(c);
    expect(screen.queryByTestId('task-row')).toBeNull();
    fireEvent.keyDown(c, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(proj);
    c.focus();
    fireEvent.keyDown(c, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(proj);
    fireEvent.click(c);
    expect(log).toEqual(['labeo:L1']);
  });
});

describe('rows and menus', () => {
  it("rename a Labeo chat (double-click) goes to labeo:rename; a standalone chat's menu deletes after confirm", async () => {
    api.respond('labeo:rename', true);
    api.respond('tasks:delete', true);
    render(<Harness tasks={{ state: 'ready', value: [task('k1'), task('k2')] }} labeo={[chat('L1', ['k2'])]} />);
    fireEvent.doubleClick(within(chatNode('L1')).getByTestId('tree-chat'));
    const input = await screen.findByTestId('rename-input');
    fireEvent.change(input, { target: { value: 'Checkout page' } });
    fireEvent.submit(input.closest('form')!);
    fireEvent.contextMenu(within(chatNode('k1')).getByTestId('tree-chat'));
    fireEvent.click(within(screen.getByTestId('row-menu')).getByTestId('menu-delete'));
    fireEvent.click(screen.getByTestId('delete-confirm'));
    await waitFor(() => expect(api.calls.map((c) => [c.channel, c.req])).toEqual(expect.arrayContaining([
      ['labeo:rename', { chatId: 'L1', title: 'Checkout page' }], ['tasks:delete', { taskId: 'k1' }],
    ])));
  });

  it('search filters chats by title and thread; empty, loading and no-project states', () => {
    const { unmount } = render(<Harness tasks={{ state: 'ready', value: [task('k1', { title: 'Fix CSS' }), task('solo')] }} labeo={[chat('L1', ['k1'])]} />);
    fireEvent.change(screen.getByTestId('search'), { target: { value: 'css' } });
    expect(screen.getAllByTestId('tree-chat').map((c) => c.dataset.id)).toEqual(['L1']);
    fireEvent.change(screen.getByTestId('search'), { target: { value: 'nothing like this' } });
    expect(screen.getByTestId('tasks-no-match')).toBeTruthy();
    unmount();
    const r = render(<Harness tasks={{ state: 'loading' }} />);
    expect(screen.getByTestId('tasks-loading')).toBeTruthy();
    r.unmount();
    render(<Harness projects={[]} />);
    expect(screen.getByTestId('tasks-no-projects')).toBeTruthy();
    expect((screen.getByTestId('new-task') as HTMLButtonElement).disabled).toBe(true);
  });

  it('New chat: picker per project; Shift-click uses the current project', () => {
    const log: string[] = [];
    render(<Harness log={log} currentProject="p2" />);
    fireEvent.click(screen.getByTestId('new-task'), { shiftKey: true });
    expect(log).toContain('labeo-new:p2');
    fireEvent.click(screen.getByTestId('new-task'));
    fireEvent.click(within(screen.getByTestId('project-picker')).getByTestId('menu-project-p1'));
    expect(log).toContain('labeo-new:p1');
  });

  it('rows are 30px tree rows with the "..." as the only hover action', () => {
    render(<Harness tasks={{ state: 'ready', value: [task('k1')] }} labeo={[chat('L1', ['k1'])]} />);
    const row = within(chatNode('L1')).getByTestId('tree-chat').closest('.task-row')!;
    expect(row.classList.contains('tree-row')).toBe(true);
    expect([...row.querySelectorAll('.row-actions button')].map((b) => b.getAttribute('data-testid'))).toEqual(['row-more']);
  });
});

describe('elapsed time while running', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('advances every second on the running thread and its chat row, then switches back and stops ticking', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(NOW);
    const running = task('k1', { status: 'running', group: 'running', runningSince: iso(0), lastActivityAt: iso(0) });
    const { rerender } = render(<Harness tasks={{ state: 'ready', value: [running] }} labeo={[chat('L1', ['k1'])]} />);
    const chatAge = () => within(chatNode('L1')).getByTestId('tree-chat').querySelector('.row-age')!.textContent;
    expect(chatAge()).toBe('0s');
    act(() => { vi.advanceTimersByTime(1000); });
    expect(chatAge()).toBe('1s');
    act(() => { vi.advanceTimersByTime(58_000); });
    expect(chatAge()).toBe('59s');
    act(() => { vi.advanceTimersByTime(1000); });
    expect(chatAge()).toBe('1m');
    fireEvent.click(within(chatNode('L1')).getByTestId('tree-chat'));
    expect(vi.getTimerCount()).toBe(1); // one shared ticker for every row

    const done = task('k1', { status: 'done', group: 'done', runningSince: null, lastActivityAt: iso(-120_000) });
    rerender(<Harness tasks={{ state: 'ready', value: [done] }} labeo={[chat('L1', ['k1'], { updatedAt: iso(-120_000) })]} />);
    expect(chatAge()).toBe('2m');
    expect(vi.getTimerCount()).toBe(0);
  });
});
