// @vitest-environment happy-dom
// "Delete chat" from the chat dropdown's row menu (hover / keyboard focus "…") and from the chat header's "…" menu.
// No confirmation: the first click (or the Delete key on a focused row) goes through labeo:delete (main stops a live run
// first and never touches project files or git state). When the open chat is deleted, the most recent remaining chat of
// the project opens, else New chat. A failed delete keeps the chat and shows the error inline, with no dialog.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AgentView } from '../../../core/types/task-view';
import type { LabeoChatSummary, LabeoChatView } from '../../../core/types/labeo-chat';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { App } from '../../App';
import { resetModelCache } from '../tasks/ModelPicker';
import { en, ja } from '../../../shared/copy/catalogue';

let api: FakeApi;
beforeEach(() => { resetModelCache(); localStorage.clear(); api = installFakeApi(); });
afterEach(() => cleanup());

const SLOW = { timeout: 5000 };
const PROJECTS = [{ id: 'p1', name: 'shop', repoRoot: 'D:\\shop', folderGrants: [] }] as never;
const AGENTS = [{ id: 'a', displayName: 'Claude Code', mark: 'claude', models: [], availability: { status: 'ready' }, auth: { mode: 'api-key' } }] as unknown as AgentView[];
const chat = (id: string, title: string, updatedAt: string): LabeoChatSummary =>
  ({ id, projectId: 'p1', title, updatedAt, childTaskIds: [], needsYou: false }) as unknown as LabeoChatSummary;

/** Every IPC channel the app called; a delete must call only labeo:delete / tasks:delete, nothing that writes files or git. */
const FILE_OR_GIT = /^(git|checkpoints?|changes|files?|fs|undo|restore|revert)[:]/;
/** Boots the app with these Labeo chats; labeo:delete removes one from the list (or fails when `deleteOk` is false). */
function boot(initial: LabeoChatSummary[], deleteOk = true) {
  let chats = [...initial];
  api.respond('projects:list', PROJECTS);
  api.respond('agents:list', AGENTS as never);
  api.respond('agents:models', [] as never);
  api.respond('tasks:list', []);
  api.respond('tasks:activity', []);
  api.respond('ui:prefs', { theme: 'dark', chatWidth: 380, chatHidden: false, lastProjectId: 'p1' });
  api.respond('notifications:counts', { unread: 0, unreadByTask: {}, tasksNeedingYou: 0 });
  api.respond('labeo:list', () => chats);
  api.respond('labeo:get', (r) => {
    const c = chats.find((x) => x.id === r.chatId);
    return c ? ({ id: c.id, projectId: 'p1', title: c.title, items: [], models: {} } as unknown as LabeoChatView) : null;
  });
  api.respond('labeo:delete', (r) => { if (!deleteOk) return false; chats = chats.filter((c) => c.id !== r.chatId); return true; });
  render(<App />);
}
const deletes = () => api.calls.filter((c) => c.channel === 'labeo:delete');
const switchTitle = () => screen.getByTestId('chat-switch-title').textContent;

async function openChat(title: string) {
  fireEvent.click(await screen.findByTestId('chat-switch', {}, SLOW));
  const row = (await screen.findAllByTestId('switch-chat', {}, SLOW)).find((b) => b.textContent?.includes(title))!;
  fireEvent.click(row);
  await waitFor(() => expect(screen.getByTestId('labeo-title').textContent).toBe(title), SLOW);
}
/** Opens the dropdown, then the "…" menu of the row with this title, and picks "Delete chat". */
async function deleteFromRow(title: string) {
  fireEvent.click(screen.getByTestId('chat-switch'));
  const row = (await screen.findAllByTestId('switch-chat', {}, SLOW)).find((b) => b.textContent?.includes(title))!;
  const more = row.parentElement!.querySelector<HTMLButtonElement>('[data-testid="switch-row-more"]')!;
  expect(more.getAttribute('aria-label')).toBe(`Chat actions: ${title}`);
  fireEvent.click(more);
  const menu = await screen.findByTestId('switch-row-menu');
  expect([...menu.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).toEqual(['Rename', 'Delete chat']);
  fireEvent.click(screen.getByTestId('menu-delete-chat'));
}

const OLD = '2026-11-20T10:00:00.000Z';
const MID = '2026-11-24T10:00:00.000Z';
const NEW = '2026-11-26T10:00:00.000Z';
const API = 'API図鑑を久しぶりに触っていこうかと思います。';

describe('delete chat', () => {
  it('the first click deletes at once, with no dialog, and touches no project files or git state', async () => {
    boot([chat('A', API, NEW), chat('B', 'Older chat', OLD)]);
    await openChat(API);
    const before = api.calls.length;
    await deleteFromRow('Older chat');
    await waitFor(() => expect(deletes().map((c) => c.req)).toEqual([{ chatId: 'B' }]));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.calls.slice(before).map((c) => c.channel).filter((ch) => FILE_OR_GIT.test(ch))).toEqual([]);
    expect(screen.getByTestId('labeo-title').textContent).toBe(API); // the open chat stays open
    fireEvent.click(screen.getByTestId('chat-switch'));
    await waitFor(() => expect(screen.getAllByTestId('switch-chat').map((b) => b.dataset['id'])).toEqual(['A']));
  });

  it('deleting the open chat opens the most recent remaining chat of the project', async () => {
    boot([chat('A', API, NEW), chat('B', 'Older chat', OLD), chat('C', 'Recent chat', MID)]);
    await openChat(API);
    await deleteFromRow(API);
    await waitFor(() => expect(deletes().map((c) => c.req)).toEqual([{ chatId: 'A' }]));
    await waitFor(() => expect(screen.getByTestId('labeo-title').textContent).toBe('Recent chat'), SLOW);
    fireEvent.click(screen.getByTestId('chat-switch'));
    await waitFor(() => expect(screen.getAllByTestId('switch-chat').map((b) => b.dataset['id'])).toEqual(['C', 'B']));
  });

  it('deleting the last chat opens New chat', async () => {
    boot([chat('A', API, NEW)]);
    await openChat(API);
    await deleteFromRow(API);
    await waitFor(() => expect(switchTitle()).toBe('New chat'), SLOW);
    expect(screen.getByTestId('labeo-empty')).toBeTruthy();
  });

  it('a failed delete (e.g. the run could not be stopped) keeps the chat and shows the error inline, no dialog', async () => {
    boot([chat('A', API, NEW)], false);
    await openChat(API);
    await deleteFromRow(API);
    const err = await screen.findByTestId('delete-error');
    expect(err.getAttribute('role')).toBe('alert');
    expect(err.textContent).toBe(en.common.error);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(switchTitle()).toBe(API);
    expect(screen.getByTestId('labeo-title').textContent).toBe(API);
  });

  it('the Delete key on a focused row deletes at once', async () => {
    boot([chat('A', API, NEW)]);
    await openChat(API);
    fireEvent.click(screen.getByTestId('chat-switch'));
    const row = (await screen.findAllByTestId('switch-chat', {}, SLOW))[0]!;
    fireEvent.keyDown(row, { key: 'Delete' });
    await waitFor(() => expect(deletes().map((c) => c.req)).toEqual([{ chatId: 'A' }]));
    await waitFor(() => expect(switchTitle()).toBe('New chat'), SLOW);
  });

  it('the sidebar delete button deletes the current chat at once', async () => {
    boot([chat('A', API, NEW)]);
    await openChat(API);
    const row = (await screen.findAllByTestId('ai-rail-chat', {}, SLOW)).find((b) => b.textContent?.includes(API))!;
    fireEvent.click(row.parentElement!.querySelector('[data-testid="ai-rail-chat-more"]')!);
    fireEvent.click(await screen.findByTestId('menu-delete-chat'));
    await waitFor(() => expect(deletes().map((c) => c.req)).toEqual([{ chatId: 'A' }]));
    await waitFor(() => expect(switchTitle()).toBe('New chat'), SLOW);
  });

  it('a failed delete from the sidebar keeps the chat and shows the error', async () => {
    boot([chat('A', API, NEW)], false);
    await openChat(API);
    const row = (await screen.findAllByTestId('ai-rail-chat', {}, SLOW)).find((b) => b.textContent?.includes(API))!;
    fireEvent.click(row.parentElement!.querySelector('[data-testid="ai-rail-chat-more"]')!);
    fireEvent.click(await screen.findByTestId('menu-delete-chat'));
    expect((await screen.findByTestId('delete-error')).textContent).toBe(en.common.error);
    expect(screen.getByTestId('labeo-title').textContent).toBe(API);
  });

  it('Rename stays in the row menu', async () => {
    boot([chat('A', API, NEW)]);
    await openChat(API);
    fireEvent.click(screen.getByTestId('chat-switch'));
    fireEvent.click((await screen.findAllByTestId('switch-row-more', {}, SLOW))[0]!);
    fireEvent.click(await screen.findByTestId('menu-rename'));
    expect(await screen.findByTestId('rename-input')).toBeTruthy();
  });

  it('every new string has English and Japanese copy', () => {
    for (const k of ['deleteChat', 'more', 'chatActions'] as const) {
      expect(en.ws[k]).toBeTruthy();
      expect(ja.ws?.[k]).toBeTruthy();
    }
  });
});
