// @vitest-environment happy-dom
// Teammates in the UI: "New teammate" in the sidebar (name + role), the teammate row with its idle / running
// indicator, rename and delete (with confirmation), and the teammate chat: its role in the header, no "Who should
// handle this?" card, and the same-file warning.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AgentView, TaskSummary } from '../../../core/types/task-view';
import type { LabeoChatSummary, LabeoChatView } from '../../../core/types/labeo-chat';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { App } from '../../App';
import { LabeoChatView as View } from '../labeo/LabeoChatView';
import { TeammateDialog } from './TeammateDialog';
import { resetModelCache } from '../tasks/ModelPicker';

let api: FakeApi;
beforeEach(() => { resetModelCache(); api = installFakeApi(); });
afterEach(() => cleanup());

const SLOW = { timeout: 5000 };
const AT = '2026-11-26T10:00:00.000Z';
const ROLE = 'Owns UI, pages and styling under src/renderer';
const PROJECTS = [{ id: 'p1', name: 'shop', repoRoot: 'D:\\shop', folderGrants: [] }] as never;
const AGENTS = [
  { id: 'a', displayName: 'Claude Code', mark: 'claude', models: [], availability: { status: 'ready' }, auth: { mode: 'api-key' } },
  { id: 'b', displayName: 'Cursor', mark: 'cursor', models: [], availability: { status: 'ready' }, auth: { mode: 'api-key' } },
] as unknown as AgentView[];

const teammate = (id: string, name: string, kids: string[] = []): LabeoChatSummary =>
  ({ id, projectId: 'p1', title: name, updatedAt: AT, childTaskIds: kids, needsYou: false, teammate: { name, role: ROLE } }) as unknown as LabeoChatSummary;
const running = (id: string): TaskSummary => ({
  id, title: `Turn ${id}`, projectId: 'p1', projectName: 'shop', agentId: 'a', agentName: 'Claude Code', agentMark: 'claude', status: 'running',
  group: 'running', lastActivityAt: AT, createdAt: AT, runningSince: AT, unread: false, needsYou: false, pinned: false, snoozedUntil: null, settledAt: null,
} as unknown as TaskSummary);

function boot(initial: LabeoChatSummary[], tasks: TaskSummary[] = []) {
  let list = [...initial];
  api.respond('projects:list', PROJECTS);
  api.respond('agents:list', AGENTS as never);
  api.respond('agents:models', [] as never);
  api.respond('tasks:list', tasks);
  api.respond('tasks:activity', []);
  api.respond('ui:prefs', { theme: 'dark', groupByProject: false, sidebarWidth: 300, sidebarCollapsed: false, closedSections: [], lastProjectId: 'p1' });
  api.respond('notifications:counts', { unread: 0, unreadByTask: {}, tasksNeedingYou: 0 });
  api.respond('labeo:list', () => list);
  api.respond('labeo:get', (r) => {
    const c = list.find((x) => x.id === r.chatId);
    return c ? ({ id: c.id, projectId: 'p1', title: c.title, items: [], models: {}, teammate: c.teammate } as unknown as LabeoChatView) : null;
  });
  api.respond('labeo:create-teammate', (r) => {
    list = [teammate('T9', r.name), ...list];
    return { ok: true, chatId: 'T9' };
  });
  api.respond('labeo:rename', (r) => { list = list.map((c) => (c.id === r.chatId ? { ...c, title: r.title, teammate: { name: r.title, role: ROLE } } : c)); return true; });
  api.respond('labeo:delete', (r) => { list = list.filter((c) => c.id !== r.chatId); return true; });
  render(<App />);
}
const rows = () => screen.queryAllByTestId('tree-chat');
const row = (id: string) => rows().find((r) => r.getAttribute('data-id') === id)!;

describe('teammates in the sidebar', () => {
  it('"New teammate" asks for a name and a role, creates the teammate and opens its chat', async () => {
    boot([]);
    // Once the app has settled on the folder's new-chat view (it focuses its composer when it opens).
    await screen.findByTestId('chat-draft', {}, SLOW);
    fireEvent.click(await screen.findByTestId('tree-project-new-teammate', {}, SLOW));
    const dialog = screen.getByTestId('teammate-dialog');
    expect(dialog.textContent).toContain('New teammate');
    expect(document.activeElement).toBe(screen.getByTestId('teammate-name'));

    // The name is required; the role is optional (its placeholder says so).
    fireEvent.click(screen.getByTestId('teammate-save'));
    expect(screen.getByTestId('teammate-error').textContent).toBe('Give the teammate a name.');
    expect(api.calls.some((c) => c.channel === 'labeo:create-teammate')).toBe(false);
    expect((screen.getByTestId('teammate-role') as HTMLTextAreaElement).placeholder).toBe('Optional, e.g. Researches competitors, or Owns UI and styling');
    fireEvent.change(screen.getByTestId('teammate-name'), { target: { value: 'Frontend' } });

    fireEvent.change(screen.getByTestId('teammate-role'), { target: { value: ROLE } });
    fireEvent.click(screen.getByTestId('teammate-save'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'labeo:create-teammate')?.req).toEqual({ projectId: 'p1', name: 'Frontend', role: ROLE }));
    await waitFor(() => expect(screen.queryByTestId('teammate-dialog')).toBeNull());
    await waitFor(() => expect(row('T9')).toBeTruthy(), SLOW);
    expect(row('T9').getAttribute('data-teammate')).toBe('true');
    await waitFor(() => expect(screen.getByTestId('labeo-title').textContent).toBe('Frontend'), SLOW);
    expect(screen.getByTestId('labeo-teammate-role').textContent).toContain(ROLE);
  });

  it('each teammate is one row with its name and an idle or running indicator', async () => {
    boot([teammate('T1', 'Frontend', ['k1']), teammate('T2', 'Backend')], [running('k1')]);
    await waitFor(() => expect(rows()).toHaveLength(2), SLOW);
    expect(within(row('T1')).getByText('Frontend')).toBeTruthy();
    expect(within(row('T1')).getByTestId('dot-running')).toBeTruthy();
    expect(within(row('T1')).queryByTestId('teammate-idle')).toBeNull();
    expect(within(row('T2')).getByTestId('teammate-idle').getAttribute('aria-label')).toBe('Idle');
    expect(within(row('T2')).queryByTestId('dot-running')).toBeNull();
  });

  it('renames a teammate from its row, and deletes it only after confirmation', async () => {
    boot([teammate('T1', 'Frontend')]);
    await waitFor(() => expect(row('T1')).toBeTruthy(), SLOW);

    fireEvent.click(row('T1').parentElement!.querySelector<HTMLButtonElement>('[data-testid="row-more"]')!);
    fireEvent.click(screen.getByTestId('menu-rename'));
    const input = screen.getByTestId('rename-input');
    fireEvent.change(input, { target: { value: 'Web UI' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'labeo:rename')?.req).toEqual({ chatId: 'T1', title: 'Web UI' }));
    await waitFor(() => expect(within(row('T1')).getByText('Web UI')).toBeTruthy(), SLOW);

    fireEvent.click(row('T1').parentElement!.querySelector<HTMLButtonElement>('[data-testid="row-more"]')!);
    fireEvent.click(screen.getByTestId('menu-delete'));
    const confirm = screen.getByTestId('teammate-delete-dialog');
    expect(confirm.textContent).toContain('Delete Web UI?');
    expect(document.activeElement).toBe(screen.getByTestId('teammate-delete-keep'));
    // Cancel keeps it.
    fireEvent.click(screen.getByTestId('teammate-delete-keep'));
    expect(api.calls.some((c) => c.channel === 'labeo:delete')).toBe(false);
    expect(row('T1')).toBeTruthy();

    fireEvent.click(row('T1').parentElement!.querySelector<HTMLButtonElement>('[data-testid="row-more"]')!);
    fireEvent.click(screen.getByTestId('menu-delete'));
    fireEvent.click(screen.getByTestId('teammate-delete-confirm'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'labeo:delete')?.req).toEqual({ chatId: 'T1' }));
    await waitFor(() => expect(rows()).toHaveLength(0), SLOW);
  });
});

describe('the teammate dialog', () => {
  it('creates a teammate with only a name (the role is optional)', async () => {
    api.respond('labeo:create-teammate', { ok: true, chatId: 'T5' });
    let saved: string | null = null;
    render(<TeammateDialog mode={{ kind: 'create', projectId: 'p1' }} onClose={() => {}} onSaved={(id) => { saved = id; }} />);
    fireEvent.change(screen.getByTestId('teammate-name'), { target: { value: 'Designer' } });
    fireEvent.click(screen.getByTestId('teammate-save'));
    await waitFor(() => expect(saved).toBe('T5'));
    expect(api.calls.find((c) => c.channel === 'labeo:create-teammate')?.req).toEqual({ projectId: 'p1', name: 'Designer', role: '' });
    expect(screen.queryByTestId('teammate-error')).toBeNull();
  });
});

describe('a teammate chat', () => {
  const VIEW = {
    id: 'T1', projectId: 'p1', title: 'Frontend', models: {}, teammate: { name: 'Frontend', role: ROLE },
    items: [
      { kind: 'user', id: 'u1', at: AT, text: 'restyle the sidebar', attachmentNames: [] },
      // An old card can never show in a teammate chat: its messages always go to the teammate.
      { kind: 'choice', id: 'c1', at: AT, userEntryId: 'u1', reason: '', text: 'x', attachments: [], options: ['a', 'b'], resolved: null, optionViews: [] },
      { kind: 'notice', id: 'n1', at: AT, code: 'same-file', agentId: null, path: 'src/renderer/App.tsx', other: 'Backend' },
    ],
  } as unknown as LabeoChatView;

  it('with only a name: no role line, an "Add role" action that saves a role; an empty role clears it again', async () => {
    let role = '';
    api.respond('labeo:get', () => ({ ...VIEW, items: [], teammate: { name: 'Designer', role } }) as unknown as LabeoChatView);
    api.respond('labeo:update-teammate', (r) => { role = (r.role ?? '').trim(); return { ok: true }; });
    render(<View chatId="T1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    fireEvent.click(await screen.findByTestId('labeo-add-role'));
    expect(screen.queryByTestId('labeo-teammate-role')).toBeNull();
    expect(screen.getByTestId('teammate-dialog').getAttribute('data-mode')).toBe('edit');
    fireEvent.change(screen.getByTestId('teammate-role'), { target: { value: 'Owns colours' } });
    fireEvent.click(screen.getByTestId('teammate-save'));
    await waitFor(() => expect(screen.getByTestId('labeo-teammate-role').textContent).toBe('Teammate: Owns colours'));
    expect(screen.queryByTestId('labeo-add-role')).toBeNull();
    expect(api.calls.find((c) => c.channel === 'labeo:update-teammate')?.req).toEqual({ chatId: 'T1', name: 'Designer', role: 'Owns colours' });
    // Edit role, clear it, save: back to "Add role".
    fireEvent.click(screen.getByTestId('ctl-more'));
    fireEvent.click(await screen.findByTestId('menu-edit-teammate'));
    fireEvent.change(screen.getByTestId('teammate-role'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('teammate-save'));
    await waitFor(() => expect(screen.getByTestId('labeo-add-role')).toBeTruthy());
    expect(screen.queryByTestId('labeo-teammate-role')).toBeNull();
  });

  it('shows its role, the same composer with Auto, no choice card, and a clear same-file warning', async () => {
    api.respond('labeo:get', VIEW);
    render(<View chatId="T1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    const warn = await screen.findByTestId('labeo-notice');
    expect(warn.getAttribute('data-code')).toBe('same-file');
    expect(warn.getAttribute('role')).toBe('alert');
    expect(warn.textContent).toBe('Backend edited src/renderer/App.tsx at the same time as this chat. Check the file before continuing so neither change is lost.');
    expect(screen.queryByTestId('labeo-choice')).toBeNull();
    expect(screen.queryByText('Who should handle this?')).toBeNull();
    expect(screen.getByTestId('labeo-teammate-role').textContent).toBe(`Teammate: ${ROLE}`);
    expect(screen.getByTestId('labeo-model').textContent).toBe('Auto');
    expect(screen.getByTestId('labeo-composer')).toBeTruthy();
  });
});
