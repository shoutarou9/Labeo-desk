// @vitest-environment happy-dom
// The agent chat, the Labeo chat and an agent thread opened from the tree share one ChatLayout: the same centred
// content column (same computed max-width) and the same composer container, with the same top-bar buttons.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { AgentView, TaskDetail } from '../../core/types/task-view';
import { installFakeApi, type FakeApi } from '../fake-api.test-util';
import { TaskDetailView } from '../features/tasks/TaskDetailView';
import { LabeoChatView } from '../features/labeo/LabeoChatView';
import { ThreadBreadcrumb } from '../features/labeo/ThreadBreadcrumb';
// The real stylesheet, so computed widths come from base.css itself.
import CSS from './base.css?raw';

let api: FakeApi;
beforeEach(() => {
  api = installFakeApi();
  api.respond('app:info', { version: '0', locale: 'en-US', testAgents: false });
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
});
afterEach(() => { cleanup(); document.head.innerHTML = ''; });

const AT = '2026-11-20T10:00:00.000Z';
const DETAIL = {
  summary: { id: 't1', title: 'Fix', projectId: 'p1', projectName: 'shop', agentId: 'a1', agentName: 'Claude Code', agentMark: 'claude', status: 'done', group: 'done', lastActivityAt: AT, createdAt: AT },
  task: { id: 't1', projectId: 'p1', title: 'Fix', instruction: 'Fix it.', agentId: 'a1', state: { status: 'done' }, runIds: [] },
  runs: [], decisions: [], changeSet: null, liveRunId: null, gitBranch: null, checkpoints: [],
  controls: { start: false, stop: false, cancel: false, retry: false, followUp: true, merge: false, discard: false, keepBranch: false, openFolder: false },
} as unknown as TaskDetail;
const PROJECT = { id: 'p1', name: 'shop', repoRoot: 'D:\\shop', folderGrants: [] } as never;
const AGENTS = [{ id: 'a', displayName: 'Claude Code', mark: 'claude', models: [], availability: { status: 'ready' }, auth: { mode: 'api-key' } }] as unknown as AgentView[];

/** Max-width of the content column and the composer's column, plus the composer container's identity. */
function frame(root: HTMLElement) {
  const columns = [...root.querySelectorAll<HTMLElement>('[data-chat-column]')];
  const dock = within(root).getByTestId('composer-dock');
  const content = columns.find((c) => !dock.contains(c))!;
  const composerColumn = dock.firstElementChild as HTMLElement;
  return {
    content: getComputedStyle(content).maxWidth,
    composerColumn: getComputedStyle(composerColumn).maxWidth,
    composerParent: composerColumn.className,
    composer: !!within(dock).getByTestId('composer'),
    header: ['browser-toggle', 'ctl-more'].map((id) => !!within(within(root).getByTestId('topbar')).queryByTestId(id)),
  };
}

describe('shared chat layout', () => {
  it('the agent chat and the Labeo chat render the same content column and composer container', async () => {
    api.respond('tasks:get', DETAIL);
    api.respond('tasks:activity', []);
    render(<TaskDetailView taskId="t1" onBack={() => {}} />);
    const agent = frame(await screen.findByTestId('task-detail'));
    cleanup();
    render(<LabeoChatView chatId={null} project={PROJECT} agents={AGENTS} onCreated={() => {}} />);
    const labeo = frame(screen.getByTestId('labeo-chat'));
    expect(agent.content).toBe('820px');
    expect(labeo.content).toBe(agent.content);
    expect(labeo.composerColumn).toBe(agent.composerColumn);
    expect(labeo.composerParent).toBe(agent.composerParent);
    expect(labeo.composer).toBe(true);
    expect(agent.header).toEqual([false, true]);
    expect(labeo.header).toEqual([false, false]);
  });

  it('a thread opened from the tree uses the same layout with the breadcrumb on top', async () => {
    api.respond('tasks:get', DETAIL);
    api.respond('tasks:activity', []);
    render(<TaskDetailView taskId="t1" onBack={() => {}} breadcrumb={<ThreadBreadcrumb project="shop" chat="Chat" onOpenChat={() => {}} />} />);
    const view = await screen.findByTestId('task-detail');
    expect(view.firstElementChild?.getAttribute('data-testid')).toBe('thread-breadcrumb');
    expect(frame(view).content).toBe('820px');
  });
});
