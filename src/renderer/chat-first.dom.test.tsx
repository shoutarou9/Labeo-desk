// @vitest-environment happy-dom
// Chat-first: an open project starts on a new chat (no project page). "New chat" in the chat dropdown starts a new
// chat too. What waits for the user (Alt+2, a tray click, a notification without a chat) opens the most recent
// waiting chat directly.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AgentView } from '../core/types/task-view';
import type { LabeoChatSummary, LabeoChatView } from '../core/types/labeo-chat';
import { installFakeApi, type FakeApi } from './fake-api.test-util';
import { App } from './App';
import { resetModelCache } from './features/tasks/ModelPicker';

let api: FakeApi;
beforeEach(() => { resetModelCache(); api = installFakeApi(); });
afterEach(() => cleanup());

const SLOW = { timeout: 5000 };
const PROJECTS = [{ id: 'p1', name: 'shop', repoRoot: 'D:\\shop', folderGrants: [] }] as never;
const AGENTS = [{ id: 'a', displayName: 'Claude Code', mark: 'claude', models: [], availability: { status: 'ready' }, auth: { mode: 'api-key' } }] as unknown as AgentView[];
const chat = (id: string, updatedAt: string, needsYou: boolean): LabeoChatSummary =>
  ({ id, projectId: 'p1', title: `Chat ${id}`, updatedAt, childTaskIds: [], needsYou }) as unknown as LabeoChatSummary;

function boot(chats: LabeoChatSummary[]) {
  api.respond('projects:list', PROJECTS);
  api.respond('agents:list', AGENTS as never);
  api.respond('agents:models', [] as never);
  api.respond('tasks:list', []);
  api.respond('tasks:activity', []);
  api.respond('ui:prefs', { theme: 'dark', chatWidth: 380, chatHidden: false, lastProjectId: 'p1' });
  api.respond('notifications:counts', { unread: 0, unreadByTask: {}, tasksNeedingYou: 0 });
  api.respond('labeo:list', chats);
  api.respond('labeo:get', (r) => {
    const c = chats.find((x) => x.id === r.chatId);
    return c ? ({ id: c.id, projectId: 'p1', title: c.title, items: [], models: {} } as unknown as LabeoChatView) : null;
  });
  render(<App />);
}
const title = () => screen.getByTestId('labeo-title').textContent;
/** Waits until the chat list has loaded: its chats show in the chat dropdown (opened, then closed again). */
async function chatsLoaded() {
  fireEvent.click(await screen.findByTestId('chat-switch', {}, SLOW));
  await screen.findAllByTestId('switch-chat', {}, SLOW);
  fireEvent.click(screen.getByTestId('chat-switch'));
}

describe('chat-first layout', () => {
  it('an open project starts on a new chat; there is no project page', async () => {
    boot([chat('A', '2026-11-26T10:00:00.000Z', false)]);
    await screen.findByTestId('chat-draft', {}, SLOW);
    expect(screen.queryByTestId('project-home')).toBeNull();
  });

  it('a chat opens from the chat dropdown, and "New chat" there starts a new chat in that project', async () => {
    boot([chat('A', '2026-11-26T10:00:00.000Z', false)]);
    await screen.findByTestId('chat-draft', {}, SLOW);
    fireEvent.click(await screen.findByTestId('chat-switch', {}, SLOW));
    fireEvent.click(await screen.findByTestId('switch-chat', {}, SLOW));
    await waitFor(() => expect(title()).toBe('Chat A'), SLOW);
    expect(screen.getByTestId('chat-switch-title').textContent).toBe('Chat A');
    fireEvent.click(screen.getByTestId('chat-switch'));
    fireEvent.click(screen.getByTestId('switch-new'));
    await waitFor(() => expect(screen.getByTestId('chat-switch-title').textContent).toBe('New chat'), SLOW);
    expect(screen.getByTestId('labeo-empty')).toBeTruthy();
  });

  it('Alt+2 opens the most recent waiting chat', async () => {
    boot([chat('old', '2026-11-26T09:00:00.000Z', true), chat('new', '2026-11-26T11:00:00.000Z', true), chat('idle', '2026-11-26T12:00:00.000Z', false)]);
    await screen.findByTestId('chat-draft', {}, SLOW);
    await chatsLoaded();
    fireEvent.keyDown(window, { key: '2', altKey: true });
    await waitFor(() => expect(title()).toBe('Chat new'), SLOW);
  });

  it('a notification or tray click without a chat (taskId null) opens the most recent waiting chat', async () => {
    boot([chat('w', '2026-11-26T09:00:00.000Z', true)]);
    await screen.findByTestId('chat-draft', {}, SLOW);
    await chatsLoaded();
    act(() => api.pushNavigate({ taskId: null, focus: 'inbox' }));
    await waitFor(() => expect(title()).toBe('Chat w'), SLOW);
  });

  it('nothing waiting: Alt+2 leaves the new chat open', async () => {
    boot([chat('idle', '2026-11-26T12:00:00.000Z', false)]);
    await screen.findByTestId('chat-draft', {}, SLOW);
    await chatsLoaded();
    fireEvent.keyDown(window, { key: '2', altKey: true });
    expect(screen.getByTestId('chat-draft')).toBeTruthy();
  });
});
