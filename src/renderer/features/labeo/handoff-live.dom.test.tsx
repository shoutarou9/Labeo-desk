// @vitest-environment happy-dom
// The parent Labeo chat while a handoff runs: the Thinking row with the child's latest activity as a live line, the
// child's reply streamed in as one block (punctuation-only chunks ignored), and the final answer once it is done.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import type { AgentView } from '../../../core/types/task-view';
import type { ActivityEntry } from '../../../core/types/events';
import type { LabeoChatView } from '../../../core/types/labeo-chat';
import { t } from '../../../shared/copy/catalogue';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { LabeoChatView as View } from './LabeoChatView';
import { resetModelCache } from '../tasks/ModelPicker';

let api: FakeApi;
beforeEach(() => {
  resetModelCache();
  api = installFakeApi(); api.respond('app:info', { version: '0', locale: 'ja-JP', testAgents: false });
  api.respond('agents:models', [{ id: null, label: 'Default' }] as never);
  api.respond('labeo:roles', []);
  // Like main: every pushed line is also in the history, served after the caller's per-run cursors. The live view
  // subscribes in an effect that React may run after the Thinking row is already on screen; a line pushed before that
  // reaches no listener and must come back through this fetch, exactly as in the app. With an always-empty history the
  // line was lost whenever the effect ran late (under full-suite load), so the test failed only in the full run.
  api.respond('tasks:activity', (req) => pushed.filter((e) => e.taskId === req.taskId && e.seq > (req.after?.[e.runId] ?? 0)));
});
afterEach(() => cleanup());

const T0 = Date.now();
const iso = (ms: number) => new Date(T0 + ms).toISOString() as never;
const PROJECT = { id: 'p1', name: 'shop', repoRoot: 'D:\shop' } as never;
const AGENTS = [{ id: 'a', displayName: 'Claude Code', mark: 'claude', models: [], availability: { status: 'ready' }, auth: { mode: 'api-key' } }] as unknown as AgentView[];
const view = (over: Record<string, unknown>): LabeoChatView => ({
  id: 'L1', projectId: 'p1' as never, title: 'ボタン', models: {},
  items: [
    { kind: 'user', id: 'u1', at: iso(0), text: '直して', attachmentNames: [] },
    { kind: 'handoff', id: 'h1', at: iso(0), userEntryId: 'u1', agentId: 'a' as never, reason: '', by: 'only-agent', childTaskId: 'kid' as never, runIndex: 0, reused: false,
      agentName: 'Claude Code', agentMark: 'claude', childTitle: 'Fix', childExists: true, status: 'running', answer: null, explain: null, decisions: [], ...over } as never,
  ],
});
let seq = 0;
let pushed: ActivityEntry[] = [];
const push = (e: Partial<ActivityEntry>) => act(() => {
  const entry = { runId: 'r1' as never, taskId: 'kid' as never, seq: ++seq, at: iso(seq), kind: 'message', source: 'agent-stream', text: '', paths: [], step: null, ...e } as ActivityEntry;
  pushed.push(entry);
  api.pushActivity(entry);
});
const mount = () => render(<View chatId="L1" project={PROJECT} agents={AGENTS} onCreated={() => {}} />);

describe('handoff live view', () => {
  beforeEach(() => { seq = 0; pushed = []; });

  it('shows the Thinking row, then the child’s latest activity as a live line', async () => {
    api.respond('labeo:get', view({}));
    mount();
    const row = await screen.findByTestId('thinking');
    expect(within(row).getByTestId('labeo-avatar').style.width).toBe('28px');
    expect(row.textContent).toBe('Thinking…');
    push({ kind: 'tool', source: 'labeo', text: 'Searching the code…' });
    await waitFor(() => expect(screen.getByTestId('thinking').textContent).toBe('Searching the code…'));
    push({ kind: 'tool', source: 'labeo', text: 'Editing index.html\nmore' });
    await waitFor(() => expect(screen.getByTestId('thinking').textContent).toBe('Editing index.html'));
  });

  it('ignores "。"-only chunks and streams the reply as one block', async () => {
    api.respond('labeo:get', view({}));
    mount();
    await screen.findByTestId('thinking');
    push({ text: '。' });
    await new Promise((r) => setTimeout(r, 40));
    expect(screen.queryByTestId('labeo-stream')).toBeNull();
    expect(screen.getByTestId('thinking').dataset.leaving).toBeUndefined();
    push({ kind: 'tool', source: 'labeo', text: 'Editing index.html' });
    push({ text: '直し' });
    push({ text: 'ました。' });
    await waitFor(() => expect(screen.getByTestId('labeo-stream').textContent).toBe('直しました。'));
    expect(screen.getAllByTestId('labeo-stream')).toHaveLength(1);
  });

  it('when done shows the final answer and the collapsed explain card instead of the live row', async () => {
    api.respond('labeo:get', view({ status: 'done', answer: '直しました。', explain: { what: '色を変更', why: null, steps: [], watchOut: null } }));
    mount();
    await waitFor(() => expect(screen.getByTestId('labeo-answer').textContent).toBe('直しました。'));
    expect(screen.queryByTestId('thinking')).toBeNull();
    expect(screen.getByTestId('labeo-explain').dataset.open).toBe('false');
  });

  it('never renders a punctuation-only answer; a failure shows the error with Retry', async () => {
    api.respond('labeo:get', view({ status: 'failed', answer: '。' }));
    api.respond('tasks:retry', undefined as never);
    mount();
    const err = await screen.findByTestId('labeo-child-failed');
    expect(screen.queryByTestId('labeo-answer')).toBeNull();
    expect(within(err).getByTestId('labeo-retry').textContent).toBe(t('labeo.retry'));
  });
});
