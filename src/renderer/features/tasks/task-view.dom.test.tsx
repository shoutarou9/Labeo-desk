// @vitest-environment happy-dom
// Task view components (M6, Rev 16 layout) in a DOM: every task state and control (top bar, "More" menu, composer),
// every decision kind inline, the deferred-question and resumed-run states, merge messages, the new-task composer and
// pre-run panel, and a long virtualized timeline.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ActivityEntry } from '../../../core/types/events';
import type { AnyDecisionRequest } from '../../../core/types/decision';
import type { Controls, TaskDetail, TaskSummary } from '../../../core/types/task-view';
import type { TaskState } from '../../../core/types/task';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { TaskDetailView } from './TaskDetailView';

let api: FakeApi;
beforeEach(() => { api = installFakeApi(); });
afterEach(() => cleanup());

const AT = '2026-11-20T10:00:00.000Z';
const NONE: Controls = { start: false, stop: false, cancel: false, retry: false, followUp: false, openFolder: false };
const on = (...names: (keyof Controls)[]): Controls => ({ ...NONE, ...Object.fromEntries(names.map((n) => [n, true])) });
const ws = 'w1' as never;
const preRun = { liveApprovals: true, commands: { kind: 'allowlist', allowed: [], otherwise: 'ask' }, fileWrites: 'workspace-only', network: 'ask', folderGrants: [], outsideGrants: 'ask' } as const;
const changeSet = {
  id: 'cs1', taskId: 't1', runId: 'r1', from: 'aaaaaaa1', to: 'bbbbbbb2', branch: 'labeo/x', cumulativeFrom: 'aaaaaaa1',
  files: [{ kind: 'added', path: 'src/feature.ts', lines: { binary: false, additions: 1, deletions: 0 } }], stats: { filesChanged: 1, additions: 1, deletions: 0 },
  summary: { oneLine: 'Added a feature flag.', source: { kind: 'agent-final-message' } }, preview: { status: 'not-configured' }, checks: [], createdAt: AT,
};

function detail(state: TaskState, controls: Controls, extra: Partial<TaskDetail> = {}): TaskDetail {
  const group = ({ draft: 'draft', proposed: 'draft', queued: 'waiting', running: 'running', 'needs-decision': 'needs-decision', interrupted: 'needs-decision', review: 'waiting', done: 'done', failed: 'failed', cancelled: 'cancelled' } as const)[state.status];
  return {
    summary: { id: 't1', title: 'Add a feature flag', projectId: 'p1', projectName: 'shop', agentId: 'a1', agentName: 'Claude Code', agentMark: 'claude', status: state.status, group, lastActivityAt: AT, createdAt: AT, unread: false, needsYou: false, pinned: false, snoozedUntil: null, settledAt: null } as unknown as TaskSummary,
    task: { id: 't1', projectId: 'p1', title: 'Add a feature flag', instruction: 'Add a flag.', agentId: 'a1', state, runIds: ['r1'] } as unknown as TaskDetail['task'],
    runs: [{ id: 'r1', sequence: 1, purpose: 'first', status: 'running', since: AT, usage: null, authMode: 'api-key', apiKeySource: 'pasted', preRun, grants: { atStart: [], addedDuringRun: [], allowedOnce: [] }, failure: null }] as unknown as TaskDetail['runs'],
    decisions: [], workspace: { path: 'C:\\wt\\t1', branch: 'labeo/x', baseBranch: 'main', released: false }, changeSet: null, liveRunId: null, controls, gitBranch: null, checkpoints: [],
    ...extra,
  };
}

async function show(d: TaskDetail, history: ActivityEntry[] = []) {
  api.respond('tasks:get', d);
  api.respond('tasks:activity', history);
  api.respond('tasks:commit', { sha: 'bbbbbbb2cafe', author: 'Labeo', date: AT as never, subject: 'labeo: run r1' });
  render(<TaskDetailView taskId="t1" onBack={() => {}} />);
  await screen.findByTestId('task-detail');
}
const on_ = (id: string) => { const b = screen.queryByTestId(id) as HTMLButtonElement | HTMLTextAreaElement | null; return !!b && !b.disabled; };
/** Every control that is on: Start / Stop / Retry in the top bar, the rest in its "More" menu, the composer, Merge. */
function enabledControls(): string[] {
  const out = ['start', 'stop', 'retry'].filter((n) => on_(`ctl-${n}`));
  fireEvent.click(screen.getByTestId('ctl-more'));
  const menu = { openFolder: 'menu-open-folder', keepBranch: 'menu-keep-branch', cancel: 'menu-cancel', discard: 'menu-discard' };
  for (const [name, id] of Object.entries(menu)) if (on_(id)) out.push(name);
  fireEvent.keyDown(screen.getByTestId('more-menu'), { key: 'Escape' });
  if (on_('follow-up-text')) out.push('followUp');
  if (screen.queryByTestId('merge')) out.push('merge');
  return out.sort();
}

describe('task detail: controls follow the task state', () => {
  const cases: [string, TaskState, Controls, Partial<TaskDetail>][] = [
    ['draft', { status: 'draft', since: AT as never }, on('start', 'cancel'), { workspace: null, runs: [] }],
    ['queued', { status: 'queued', since: AT as never, next: { kind: 'first' }, notBefore: null }, on('cancel'), { workspace: null, runs: [] }],
    ['running', { status: 'running', since: AT as never, runId: 'r1' as never, workspaceId: ws }, on('stop', 'cancel', 'openFolder'), { liveRunId: 'r1' as never }],
    ['review', { status: 'review', since: AT as never, changeSetId: 'cs1' as never, workspaceId: ws }, on('followUp', 'cancel', 'openFolder'), { changeSet: changeSet as never }],
    ['failed', { status: 'failed', since: AT as never, failure: { kind: 'agent-crashed', exitCode: 3 }, attempts: 1, workspaceId: ws }, on('retry', 'cancel', 'openFolder'), {}],
    ['done', { status: 'done', since: AT as never, outcome: { kind: 'no-changes', runId: 'r1' as never } }, NONE, { changeSet: changeSet as never, workspace: { path: 'C:\\wt', branch: 'labeo/x', baseBranch: 'main', released: true } }],
    ['cancelled', { status: 'cancelled', since: AT as never, by: 'user', reason: 'cancelled-by-user' }, NONE, {}],
    ['interrupted', { status: 'interrupted', since: AT as never, runId: 'r1' as never, workspaceId: ws }, on('cancel', 'openFolder'), {}],
  ];
  it.each(cases)('%s', async (name, state, controls, extra) => {
    await show(detail(state, controls, extra));
    const expected = Object.entries(controls).filter(([, v]) => v).map(([k]) => k).sort();
    expect(enabledControls()).toEqual(expected);
    expect(screen.getByTestId('task-detail').dataset.status).toBe(name);
  });

  it('each control calls its command (cancel asks first; no merge)', async () => {
    await show(detail({ status: 'review', since: AT as never, changeSetId: 'cs1' as never, workspaceId: ws }, on('followUp', 'cancel', 'openFolder'), { changeSet: changeSet as never }));
    fireEvent.click(screen.getByTestId('ctl-more'));
    fireEvent.click(screen.getByTestId('menu-cancel'));
    expect(api.calls.some((c) => c.channel === 'tasks:cancel')).toBe(false);
    fireEvent.click(await screen.findByTestId('ctl-cancel'));
    await waitFor(() => expect(screen.queryByTestId('confirm-bar')).toBeNull());
    fireEvent.change(screen.getByTestId('follow-up-text'), { target: { value: 'Use a toggle instead' } });
    fireEvent.click(screen.getByTestId('follow-up-send'));
    fireEvent.click(screen.getByTestId('ctl-more'));
    fireEvent.click(screen.getByTestId('menu-open-folder'));
    expect(screen.queryByTestId('merge')).toBeNull();
    expect(api.calls.map((c) => c.channel)).toEqual(expect.arrayContaining(['tasks:cancel', 'tasks:follow-up', 'tasks:open-folder']));
    expect(api.calls.find((c) => c.channel === 'tasks:follow-up')?.req).toEqual({ taskId: 't1', message: 'Use a toggle instead' });
  });

  it('result: files and per-file diff (no snapshot commit)', async () => {
    api.respond('tasks:diff', '--- a/src/feature.ts\n+++ b/src/feature.ts\n@@ -0,0 +1 @@\n+export const feature = true;');
    await show(detail({ status: 'review', since: AT as never, changeSetId: 'cs1' as never, workspaceId: ws }, on('followUp', 'cancel', 'openFolder'), { changeSet: changeSet as never }));
    expect(screen.queryByTestId('snapshot')).toBeNull();
    fireEvent.click(screen.getByTestId('file'));
    expect((await screen.findByTestId('diff')).textContent).toContain('+export const feature = true;');
  });
});

describe('task detail: decisions inline', () => {
  const dec = (prompt: AnyDecisionRequest['prompt'], origin: AnyDecisionRequest['origin'], extra: Partial<AnyDecisionRequest> = {}) => ({ id: 'd1', taskId: 't1', origin, prompt, explanation: null, status: { state: 'open' }, createdAt: AT, ...extra }) as unknown as AnyDecisionRequest;
  const waiting = (d: AnyDecisionRequest, live: boolean) => detail({ status: 'needs-decision', since: AT as never, decisionId: 'd1' as never, decisionKind: d.prompt.kind, waitingRunId: live ? 'r1' as never : null, workspaceId: ws }, live ? on('stop', 'cancel', 'openFolder') : on('cancel', 'openFolder'), { decisions: [d], liveRunId: live ? 'r1' as never : null });
  const answered = () => api.calls.filter((c) => c.channel === 'decisions:answer').map((c) => (c.req as { answer: unknown }).answer);

  it('a live permission: allow once / allow for this task / deny', async () => {
    api.respond('decisions:answer', true);
    await show(waiting(dec({ kind: 'permission', tool: 'Bash', detail: 'pnpm install', agentRationale: null }, { kind: 'agent-live', runId: 'r1' as never, token: 'x' as never }), true));
    expect(screen.getByTestId('decision').textContent).toContain('pnpm install');
    fireEvent.click(screen.getByTestId('allow-task'));
    await waitFor(() => expect(answered()).toEqual([{ kind: 'permission', allow: true, remember: 'task' }]));
  });

  it('an older stored write-outside prompt still renders; with folder grants gone it can only be allowed once', async () => {
    api.respond('decisions:answer', true);
    await show(waiting(dec({ kind: 'permission', tool: 'Write', detail: 'D:\\shared\\a.txt', agentRationale: null, action: { type: 'write-outside-workspace', path: 'D:\\shared\\a.txt', folder: 'D:\\shared' } }, { kind: 'agent-live', runId: 'r1' as never, token: 'x' as never }), true));
    expect(screen.getByTestId('decision').textContent).toContain('D:\\shared\\a.txt');
    expect(screen.queryByTestId('allow-task')).toBeNull();
    expect(screen.queryByTestId('allow-always')).toBeNull();
    fireEvent.click(screen.getByTestId('allow-once'));
    await waitFor(() => expect(answered()).toEqual([{ kind: 'permission', allow: true, remember: 'once' }]));
  });

  it('a blocked Labeo MCP question (choice) has no card or option buttons; the composer reply answers it', async () => {
    api.respond('decisions:answer', true);
    await show(waiting(dec({ kind: 'choice', text: 'Which greeting?', options: [{ id: 'hi', label: 'hi' }, { id: 'hello', label: 'hello' }] }, { kind: 'labeo-mcp', runId: 'r1' as never, callId: 'c' as never }, { explanation: { what: 'q', why: 'The file needs one.', risk: 'unknown', conceptId: null } }), true));
    expect(screen.queryByTestId('decision')).toBeNull();
    expect(screen.queryByTestId('choice-hello')).toBeNull();
    const box = screen.getByTestId('follow-up-text') as HTMLTextAreaElement;
    expect(box.disabled).toBe(false);
    fireEvent.change(box, { target: { value: 'hello' } });
    fireEvent.click(screen.getByTestId('follow-up-send'));
    await waitFor(() => expect(answered()).toEqual([{ kind: 'question', text: 'hello' }]));
  });

  it('a question left at the end of the turn is answered from the composer; then the resumed run is shown', async () => {
    api.respond('decisions:answer', true);
    await show(waiting(dec({ kind: 'question', text: 'Which colour?', suggestedAnswers: [] }, { kind: 'agent-turn-ended', runId: 'r1' as never }), false));
    expect(screen.queryByTestId('decision')).toBeNull();
    fireEvent.change(screen.getByTestId('follow-up-text'), { target: { value: 'green' } });
    fireEvent.click(screen.getByTestId('follow-up-send'));
    await waitFor(() => expect(answered()).toEqual([{ kind: 'question', text: 'green' }]));
    cleanup();
    const resumed = detail({ status: 'running', since: AT as never, runId: 'r2' as never, workspaceId: ws }, on('stop', 'cancel', 'openFolder'), { liveRunId: 'r2' as never });
    await show({ ...resumed, runs: [...resumed.runs, { ...resumed.runs[0]!, id: 'r2' as never, sequence: 2, purpose: 'answer' }] });
    expect(screen.getByTestId('resumed').textContent).toBe('Your answer started a new run.');
  });

  it('recovery without a session offers start over and cancel', async () => {
    await show(waiting(dec({ kind: 'recovery', interruptedRunId: 'r1' as never, canResumeSession: false, hasPartialChanges: true }, { kind: 'system' }), false));
    expect(screen.queryByTestId('recovery-resume')).toBeNull();
    expect(screen.getByTestId('recovery-restart')).toBeTruthy();
  });
});

describe('live view', () => {
  const line = (runId: string, seq: number, extra: Partial<ActivityEntry> = {}): ActivityEntry => ({ runId: runId as never, taskId: 't1' as never, seq, at: AT as never, kind: 'tool', source: 'agent-stream', text: `step ${seq}`, paths: [], step: null, ...extra });

  it('a progress report is labelled as the agent\'s claim; history and live lines merge without doubles', async () => {
    await show(detail({ status: 'running', since: AT as never, runId: 'r1' as never, workspaceId: ws }, on('stop'), { liveRunId: 'r1' as never }), [line('r1', 1), line('r1', 2, { kind: 'progress', source: 'labeo-mcp', text: 'starting' })]);
    await waitFor(() => expect(screen.getByTestId('live-box').dataset.count).toBe('2'));
    act(() => { api.pushActivity(line('r1', 2)); api.pushActivity(line('r1', 3)); });
    await waitFor(() => expect(screen.getByTestId('live-box').dataset.count).toBe('3'));
    const progress = screen.getAllByTestId('live-row').find((r) => r.dataset.kind === 'progress')!;
    expect(within(progress).getByText('Agent says')).toBeTruthy();
  });

  it('load: 10,000 history lines plus 10,000 live lines keep the DOM small and the view responsive', async () => {
    const history = Array.from({ length: 10_000 }, (_, i) => line('r1', i + 1));
    await show(detail({ status: 'running', since: AT as never, runId: 'r1' as never, workspaceId: ws }, on('stop'), { liveRunId: 'r1' as never }), history);
    await waitFor(() => expect(screen.getByTestId('live-box').dataset.count).toBe('10000'));
    expect(screen.getAllByTestId('live-row').length).toBeLessThan(60);
    const t0 = performance.now();
    act(() => { for (let i = 10_001; i <= 20_000; i++) api.pushActivity(line('r1', i)); });
    await waitFor(() => expect(screen.getByTestId('live-box').dataset.count).toBe('20000'));
    const ms = performance.now() - t0;
    expect(screen.getAllByTestId('live-row').length).toBeLessThan(60);
    expect(ms).toBeLessThan(3000);
    // Still responsive: a control reacts at once.
    const t1 = performance.now();
    fireEvent.click(screen.getByTestId('ctl-stop'));
    expect(api.calls.at(-1)?.channel).toBe('tasks:stop');
    expect(performance.now() - t1).toBeLessThan(200);
  });
});

describe('composer and new task', () => {
  const projects = [{ id: 'p1', name: 'shop', repoRoot: 'D:\shop', folderGrants: [] }, { id: 'p2', name: 'blog', repoRoot: 'D:\blog', folderGrants: [] }] as never;

  it('the composer sends a follow-up with Enter when the task allows one, and says why when it does not', async () => {
    api.respond('tasks:follow-up', true);
    await show(detail({ status: 'review', since: AT as never, changeSetId: 'cs1' as never, workspaceId: ws }, on('followUp'), { changeSet: changeSet as never }));
    const box = screen.getByTestId('follow-up-text') as HTMLTextAreaElement;
    expect(box.placeholder).toBe('Ask a follow-up…'); // after a finished turn the chat stays open
    expect(box.disabled).toBe(false);
    expect(screen.getByTestId('composer-mode').textContent).toBe('Asks before acting');
    fireEvent.change(box, { target: { value: 'Make it blue' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'tasks:follow-up')?.req).toEqual({ taskId: 't1', message: 'Make it blue' }));
    cleanup();
    await show(detail({ status: 'running', since: AT as never, runId: 'r1' as never, workspaceId: ws }, on('stop', 'cancel'), { liveRunId: 'r1' as never }));
    const off = screen.getByTestId('follow-up-text') as HTMLTextAreaElement;
    expect(off.disabled).toBe(true);
    expect(off.placeholder).toBe('The agent is working. Stop it to change course.');
  });

  it('the top bar shows the title, project, git branch (info), the change summary and the status', async () => {
    await show(detail({ status: 'review', since: AT as never, changeSetId: 'cs1' as never, workspaceId: ws }, on('followUp', 'cancel', 'openFolder'), { changeSet: changeSet as never, gitBranch: 'main' }));
    const bar = screen.getByTestId('topbar');
    expect(within(bar).getByRole('heading').textContent).toBe('Add a feature flag');
    expect(bar.textContent).toContain('shop');
    expect(bar.textContent).toContain('main');
    expect(bar.textContent).toContain('+1');
    expect(screen.queryByTestId('status')).toBeNull(); // no badge once the turn is over
    expect(screen.getByTestId('instruction').textContent).toContain('Add a flag.');
    cleanup();
    await show(detail({ status: 'running', since: AT as never, runId: 'r1' as never, workspaceId: ws }, on('stop'), { liveRunId: 'r1' as never }));
    expect(screen.getByTestId('status')).toBeTruthy();
  });

  it('just the conversation: compact changed-files line, run details only from the ⋯ menu, no "finished" composer', async () => {
    await show(detail({ status: 'review', since: AT as never, changeSetId: 'cs1' as never, workspaceId: ws } as never, on('followUp', 'cancel', 'openFolder'), { changeSet } as never));
    expect(screen.queryByText('Result')).toBeNull();
    expect(screen.getByTestId('files-changed').textContent).toBe('1 files changed');
    expect((screen.getByTestId('result') as HTMLDetailsElement).open).toBe(false);
    expect(screen.queryByTestId('runs')).toBeNull();
    fireEvent.click(screen.getByTestId('ctl-more'));
    fireEvent.click(screen.getByTestId('menu-run-details'));
    expect(await screen.findByTestId('runs')).toBeTruthy();
    expect((screen.getByTestId('follow-up-text') as HTMLTextAreaElement).disabled).toBe(false);
    cleanup();
    await show(detail({ status: 'review', since: AT as never, workspaceId: ws } as never, on('followUp', 'cancel', 'openFolder'), {}));
    expect(screen.queryByTestId('result')).toBeNull();
    expect(screen.queryByText('No files changed.')).toBeNull();
  });

  it('a chat is multi-turn: a finished chat keeps the composer, never says "Done", and follow-ups render in order', async () => {
    api.respond('tasks:follow-up', true);
    const at = AT as never;
    const base = { taskId: 't1' as never, at, source: 'agent-stream', paths: [], step: null } as const;
    // Even a chat an older build stored as "done" is not locked when its follow-up control is on.
    await show(detail({ status: 'done', since: AT as never, outcome: { kind: 'no-changes', runId: 'r2' } } as never, on('followUp', 'cancel'), {}), [
      { ...base, runId: 'r1' as never, seq: 1, kind: 'message', text: 'First reply.' },
      { ...base, runId: 'r2' as never, seq: 1, kind: 'message', source: 'user', text: 'Make it blue' },
      { ...base, runId: 'r2' as never, seq: 2, kind: 'message', text: 'Second reply.' },
    ] as never);
    await waitFor(() => expect(screen.getByTestId('live-box').dataset.count).toBe('3'));
    const text = screen.getByTestId('timeline').textContent ?? '';
    const order = ['Add a flag.', 'First reply.', 'Make it blue', 'Second reply.'].map((x) => text.indexOf(x));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(screen.getByTestId('follow-up-message').textContent).toBe('Make it blue'); // no "You" label
    const box = screen.getByTestId('follow-up-text') as HTMLTextAreaElement;
    expect(box.disabled).toBe(false);
    expect(box.placeholder).toBe('Ask a follow-up…');
    expect(screen.getByTestId('composer').textContent).not.toContain('Done');
    fireEvent.change(box, { target: { value: 'And green' } });
    fireEvent.click(screen.getByTestId('follow-up-send'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'tasks:follow-up')?.req).toEqual({ taskId: 't1', message: 'And green' }));
  });

  it('hides the labeo-explain block and the Started./Finished. bookends', async () => {
    const at = AT as never;
    const base = { runId: 'r1' as never, taskId: 't1' as never, at, source: 'agent-stream', paths: [], step: null } as const;
    await show(detail({ status: 'review', since: AT as never, workspaceId: ws } as never, on('followUp'), {}), [
      { ...base, seq: 1, kind: 'status', source: 'labeo', text: 'Started.' },
      { ...base, seq: 2, kind: 'message', text: 'Done it.\n\n```labeo-explain\n{"what":"x"}\n```' },
      { ...base, seq: 3, kind: 'status', source: 'labeo', text: 'Finished.' },
    ] as never);
    await waitFor(() => expect(screen.getByTestId('live-box').dataset.count).toBe('1'));
    const box = screen.getByTestId('timeline').textContent ?? '';
    expect(box).toContain('Done it.');
    expect(box).not.toContain('labeo-explain');
    expect(box).not.toContain('Started.');
    expect(box).not.toContain('Finished.');
  });

  it('a finished turn with no reply and no files shows a short notice', async () => {
    await show(detail({ status: 'done', since: AT as never, outcome: { kind: 'no-changes', runId: 'r1' as never } } as never, on('followUp'), {
      runs: [{ id: 'r1', sequence: 1, purpose: 'follow-up', status: 'succeeded', since: AT, usage: null, authMode: 'api-key', apiKeySource: 'pasted', failure: null }] as never,
    }), [
      { runId: 'r1' as never, taskId: 't1' as never, seq: 1, at: AT as never, source: 'user', paths: [], step: null, kind: 'message', text: '続き' },
    ] as never);
    expect((await screen.findByTestId('empty-reply')).textContent).toBe('No reply came back. Try again.');
  });

});
