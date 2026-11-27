// @vitest-environment happy-dom
// Opening a chat (new or existing) puts focus in the composer textarea, never on a toolbar button such as Auto-edit.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TaskDetail, TaskSummary } from '../../../core/types/task-view';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { App } from '../../App';
import { restoreFocus } from './composer-focus';

let api: FakeApi;
beforeEach(() => { api = installFakeApi(); });
afterEach(() => cleanup());

const T1 = '2026-11-24T10:00:00.000Z';

function chat(): TaskDetail {
  const summary = { id: 't1', title: 'Add a flag', projectId: 'p1', projectName: 'shop', agentId: 'a1', agentName: 'Claude Code', agentMark: 'claude', status: 'review', group: 'waiting', lastActivityAt: T1, createdAt: T1, unread: false, needsYou: false, pinned: false, snoozedUntil: null, settledAt: null } as unknown as TaskSummary;
  return {
    summary,
    task: { id: 't1', projectId: 'p1', title: 'Add a flag', instruction: 'Add a flag.', agentId: 'a1', state: { status: 'review', since: T1, workspaceId: 'w1' }, runIds: ['r1'] },
    runs: [{ id: 'r1', sequence: 1, purpose: 'first', status: 'succeeded', since: T1, usage: null, failure: null }],
    decisions: [], workspace: { path: 'C:\shop', branch: null, baseBranch: 'main', released: false }, liveRunId: null, gitBranch: null,
    controls: { start: false, stop: false, cancel: true, retry: false, followUp: true, openFolder: true },
  } as unknown as TaskDetail;
}

function setup() {
  const c = chat();
  api.respond('projects:list', [{ id: 'p1', name: 'shop', repoRoot: 'C:\shop', folderGrants: [] } as never]);
  api.respond('agents:list', []);
  api.respond('tasks:list', () => [c.summary]);
  api.respond('tasks:get', () => c);
  api.respond('tasks:activity', () => []);
  api.respond('ui:prefs', { theme: 'light', groupByProject: false, sidebarWidth: 300, sidebarCollapsed: false, closedSections: [], lastProjectId: 'p1' });
  api.respond('notifications:counts', { unread: 0, unreadByTask: {}, tasksNeedingYou: 0 });
}

describe('composer focus on open', () => {
  it('a new chat focuses the textarea', async () => {
    setup();
    render(<App />);
    const box = await screen.findByTestId('draft-composer');
    await waitFor(() => expect(document.activeElement).toBe(box));
  });

  it('an existing chat focuses the textarea', async () => {
    setup();
    render(<App />);
    await screen.findByTestId('chat-draft');
    act(() => api.pushNavigate({ taskId: 't1', focus: null } as never));
    const box = await screen.findByTestId('follow-up-text');
    await waitFor(() => expect(document.activeElement).toBe(box));
  });

  it('no composer shows the edit-mode or project chip; each keeps attach and the model menu; Shift+Tab does not change the mode', async () => {
    setup();
    render(<App />);
    const check = (bar: Element) => {
      expect(bar.querySelector('[data-testid="edit-mode-chip"]')).toBeNull();
      expect(bar.querySelector('.chip-mode, .chip-static[title="Project"]')).toBeNull();
      expect(bar.textContent).not.toMatch(/Auto-edit|Ask before edits|shop/);
      expect(bar.querySelector('[data-testid="attach-btn"]')).not.toBeNull();
      expect(bar.querySelector('[data-testid^="draft-model"], [data-testid^="model-picker"]')).not.toBeNull();
    };
    const draft = await screen.findByTestId('draft-composer');
    check(draft.closest('form')!.querySelector('.composer-bar')!);
    act(() => api.pushNavigate({ taskId: 't1', focus: null } as never));
    const box = await screen.findByTestId('follow-up-text');
    check(box.closest('form')!.querySelector('.composer-bar')!);
    fireEvent.keyDown(box, { key: 'Tab', shiftKey: true });
    expect(api.calls.some((c) => c.channel === 'tasks:set-edit-mode' || c.channel === 'projects:set-edit-mode')).toBe(false);
  });

  it('closing a composer menu returns focus to the textarea', () => {
    document.body.innerHTML = '<form class="composer"><textarea data-composer></textarea><div class="composer-bar"><button id="b">x</button></div></form><button id="out">y</button>';
    restoreFocus(document.getElementById('b'));
    expect(document.activeElement?.tagName).toBe('TEXTAREA');
    const out = document.getElementById('out')!;
    restoreFocus(out);
    expect(document.activeElement).toBe(out);
  });
});
