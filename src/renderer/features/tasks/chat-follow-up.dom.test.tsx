// @vitest-environment happy-dom
// A chat is a multi-turn conversation in the whole app: with a chat open, the composer continues THAT chat
// (tasks:follow-up with its id). Only the draft view ("New chat" / Ctrl+N) creates a chat (tasks:create).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ActivityEntry } from '../../../core/types/events';
import type { TaskDetail, TaskSummary } from '../../../core/types/task-view';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { App } from '../../App';

let api: FakeApi;
beforeEach(() => { api = installFakeApi(); });
afterEach(() => cleanup());

const T1 = '2026-11-24T10:00:00.000Z';
const T2 = '2026-11-24T10:05:00.000Z';
const RAW_KEY = /^[a-z]+\.[a-zA-Z]+$/;
const OFF = { start: false, stop: false, cancel: true, retry: false, followUp: false, openFolder: true };

function chat(status: 'review' | 'queued', runIds: string[], at: string): TaskDetail {
  const summary = { id: 't1', title: 'Add a flag', projectId: 'p1', projectName: 'shop', agentId: 'a1', agentName: 'Claude Code', agentMark: 'claude', status, group: 'waiting', lastActivityAt: at, createdAt: T1, unread: false, needsYou: false, pinned: false, snoozedUntil: null, settledAt: null } as unknown as TaskSummary;
  const state = status === 'review' ? { status, since: at, workspaceId: 'w1' } : { status, since: at, next: { kind: 'follow-up', workspaceId: 'w1', message: 'Make it blue', resumeSession: 'sess-1' }, notBefore: null };
  return {
    summary,
    task: { id: 't1', projectId: 'p1', title: 'Add a flag', instruction: 'Add a flag.', agentId: 'a1', state, runIds },
    runs: runIds.map((id, i) => ({ id, sequence: i + 1, purpose: i === 0 ? 'first' : 'follow-up', status: 'succeeded', since: at, usage: null, failure: null })),
    decisions: [], workspace: { path: 'C:\\shop', branch: null, baseBranch: 'main', released: false }, liveRunId: null, gitBranch: null,
    controls: { ...OFF, followUp: status === 'review' },
  } as unknown as TaskDetail;
}

const line = (runId: string, seq: number, text: string, source: ActivityEntry['source'] = 'agent-stream'): ActivityEntry =>
  ({ runId, taskId: 't1', seq, at: T1, kind: 'message', source, text, paths: [], step: null }) as unknown as ActivityEntry;

describe('chat follow-up in the app', () => {
  it('open chat → first turn finished → second message continues the SAME chat; chat list unchanged; turns in order', async () => {
    let current = chat('review', ['r1'], T1);
    let history: ActivityEntry[] = [line('r1', 1, 'First reply.')];
    api.respond('projects:list', [{ id: 'p1', name: 'shop', repoRoot: 'C:\\shop', folderGrants: [] } as never]);
    api.respond('agents:list', []);
    api.respond('tasks:list', () => [current.summary]);
    api.respond('tasks:get', () => current);
    // Persisted turns: history after the view's per-run cursors (what reopening the chat loads).
    api.respond('tasks:activity', (r) => history.filter((e) => e.seq > (r.after[e.runId] ?? 0)));
    api.respond('ui:prefs', { theme: 'light', chatWidth: 380, chatHidden: false, lastProjectId: 'p1' });
    api.respond('notifications:counts', { unread: 0, unreadByTask: {}, tasksNeedingYou: 0 });
    api.respond('tasks:follow-up', () => {
      // Main appends a follow-up turn to t1: queued with the stored session → resumes; the user line is persisted.
      current = chat('queued', ['r1'], T2);
      history = [...history, line('r2', 1, 'Make it blue', 'user')];
      queueMicrotask(() => api.pushActivity(history.at(-1)!));
      return true;
    });
    render(<App />);

    // Open the existing chat (the chat dropdown lists it once).
    await screen.findByTestId('chat-draft');
    const rows = async () => { fireEvent.click(screen.getByTestId('chat-switch')); const r = (await screen.findAllByTestId('switch-chat')).map((x) => x.getAttribute('data-id')); fireEvent.click(screen.getByTestId('chat-switch')); return r; };
    expect(await rows()).toEqual(['t1']);
    act(() => api.pushNavigate({ taskId: 't1', focus: null } as never));
    await screen.findByTestId('task-detail');

    const box = screen.getByTestId('follow-up-text') as HTMLTextAreaElement;
    expect(box.disabled).toBe(false);
    expect(box.placeholder).toBe('Ask a follow-up…');
    expect(box.placeholder).not.toMatch(RAW_KEY); // never a raw i18n key
    expect(screen.queryByTestId('chat-draft')).toBeNull(); // no "new chat" composer on an open chat

    fireEvent.change(box, { target: { value: 'Make it blue' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'tasks:follow-up')).toBe(true));
    expect(api.calls.find((c) => c.channel === 'tasks:follow-up')?.req).toEqual({ taskId: 't1', message: 'Make it blue' });
    expect(api.calls.some((c) => c.channel === 'tasks:create')).toBe(false); // never a new chat

    // The turn runs and finishes: main pushes the change; the view reloads the same chat.
    current = { ...chat('review', ['r1', 'r2'], T2) };
    history = [...history, line('r2', 2, 'Second reply.')];
    act(() => { api.pushActivity(history.at(-1)!); api.pushEvent({ sequence: 9, at: T2, event: { type: 'task.transitioned', taskId: 't1' } } as never); });
    await waitFor(() => expect(screen.getByTestId('timeline').textContent).toContain('Second reply.'));

    // Same chat id, still a single entry in the chat dropdown.
    expect(screen.getByTestId('task-detail')).toBeTruthy();
    expect(await rows()).toEqual(['t1']);

    const text = screen.getByTestId('timeline').textContent ?? '';
    const order = ['Add a flag.', 'First reply.', 'Make it blue', 'Second reply.'].map((x) => text.indexOf(x));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const follow = screen.getByTestId('follow-up-message');
    expect(follow.textContent).toBe('Make it blue'); // text-only bubble: no "You" label
    expect(follow.querySelector('.tl-who')).toBeNull();
    await waitFor(() => expect((screen.getByTestId('follow-up-text') as HTMLTextAreaElement).disabled).toBe(false)); // ready for the next turn
  });
});
