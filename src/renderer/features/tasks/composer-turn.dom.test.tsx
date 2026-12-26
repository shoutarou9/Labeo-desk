// @vitest-environment happy-dom
// The composer during and between turns: a "Thinking…" row with a status dot (then the latest step, in place),
// Stop in place of Send while running, and the model menu (per chat; new chats start with the agent's last pick).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ActivityEntry } from '../../../core/types/events';
import type { AgentView, TaskDetail } from '../../../core/types/task-view';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { TaskDetailView, workingLine } from './TaskDetailView';
import { catalogName, modelRowDetail, resetModelCache, splitModels } from './ModelPicker';
import { ChatDraftView } from './ChatDraftView';

let api: FakeApi;
beforeEach(() => { api = installFakeApi(); resetModelCache(); api.respond('agents:models', SDK_MODELS as never); });
afterEach(() => { cleanup(); setReducedMotion(false); });

const realMatchMedia = window.matchMedia;
/** Force prefers-reduced-motion on or off for the test (restored after each test). */
function setReducedMotion(on: boolean) {
  window.matchMedia = on
    ? ((q: string) => ({ ...realMatchMedia.call(window, q), matches: q.includes('prefers-reduced-motion'), media: q, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList)
    : realMatchMedia;
}

const AT = '2026-11-24T10:00:00.000Z';
/** The built-in fallback (no versions) vs. what the SDK reports at runtime (mocked `agents:models`). */
const MODELS = [{ id: null, label: 'Default' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }, { id: 'haiku', label: 'Haiku' }];
const LEVELS = [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }];
const SDK_MODELS = [
  { id: null, label: 'Default', description: 'Recommended' },
  { id: 'opus', label: 'Opus 9.1', description: 'Most capable', efforts: LEVELS },
  { id: 'sonnet', label: 'Sonnet 9.0', description: 'Everyday', efforts: LEVELS },
  { id: 'haiku', label: 'Haiku 9.0', description: 'Fastest' },
  { id: 'claude-opus-8-7', label: 'Opus 8.7', efforts: LEVELS },
  { id: 'claude-sonnet-8-6', label: 'Sonnet 8.6', efforts: LEVELS },
];
const line = (seq: number, kind: ActivityEntry['kind'], text: string, source: ActivityEntry['source'] = 'agent-stream'): ActivityEntry =>
  ({ runId: 'r2', taskId: 't1', seq, at: AT, kind, source, text, paths: [], step: null }) as unknown as ActivityEntry;

function chat(status: 'running' | 'review', model: string | null = null): TaskDetail {
  const running = status === 'running';
  return {
    summary: { id: 't1', title: 'Flag', projectId: 'p1', projectName: 'shop', agentId: 'claude', agentName: 'Claude Code', agentMark: 'claude', status, group: running ? 'running' : 'waiting', lastActivityAt: AT, createdAt: AT, unread: false, needsYou: false, pinned: false, snoozedUntil: null, settledAt: null },
    task: { id: 't1', projectId: 'p1', title: 'Flag', instruction: 'hai', agentId: 'claude', model, state: running ? { status, since: AT, runId: 'r2', workspaceId: 'w1' } : { status, since: AT, workspaceId: 'w1' }, runIds: ['r1', 'r2'] },
    runs: [{ id: 'r1', sequence: 1, purpose: 'first', status: 'succeeded', since: AT, usage: null, failure: null }, { id: 'r2', sequence: 2, purpose: 'follow-up', status: running ? 'running' : 'succeeded', since: AT, usage: null, failure: null }],
    decisions: [], workspace: { path: 'C:\\shop', branch: '', baseBranch: 'main', released: false }, liveRunId: running ? 'r2' : null, gitBranch: null, models: MODELS,
    controls: { start: false, stop: running, cancel: true, retry: false, followUp: !running, openFolder: true },
  } as unknown as TaskDetail;
}

async function show(d: TaskDetail, history: ActivityEntry[], onModelPicked?: (a: string, m: string | null) => void) {
  api.respond('tasks:get', d);
  api.respond('tasks:activity', history);
  render(<TaskDetailView taskId="t1" onBack={() => {}} onModelPicked={onModelPicked} />);
  await screen.findByTestId('task-detail');
}

describe('working indicator', () => {
  it('derives one live line: Thinking… → the latest step → gone once the reply streams in', () => {
    expect(workingLine('review', undefined)).toBeNull();
    expect(workingLine('running', undefined)).toBe('');
    expect(workingLine('running', line(1, 'message', 'hai', 'user'))).toBe('');
    expect(workingLine('running', line(2, 'tool', 'Editing App.tsx\n{"raw":"json"}'))).toBe('Editing App.tsx');
    expect(workingLine('running', line(3, 'message', 'Here is'))).toBeNull();
  });

  it('right after sending: the agent row says Thinking…, and Stop replaces Send', async () => {
    api.respond('tasks:stop', true);
    await show(chat('running'), [line(1, 'message', 'hai', 'user')]);
    const row = await screen.findByTestId('thinking');
    expect(row.textContent).toBe('Thinking…');
    expect(row.querySelector('[data-testid="agent-mark"]')).toBeNull();
    expect(row.querySelector('.status-dot')).toBeTruthy();
    expect(screen.queryByTestId('follow-up-send')).toBeNull();
    fireEvent.click(screen.getByTestId('composer-stop'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'tasks:stop')?.req).toEqual({ taskId: 't1' }));
  });

  it('puts the follow-up in the thread as soon as it is sent, before the run logs it', async () => {
    api.respond('tasks:follow-up', true);
    await show(chat('review'), [line(1, 'message', 'Done it.')]);
    fireEvent.change(screen.getByTestId('follow-up-text'), { target: { value: 'Make it blue' } });
    fireEvent.click(screen.getByTestId('follow-up-send'));
    expect((await screen.findByTestId('pending-message')).textContent).toBe('Make it blue');
    expect((screen.getByTestId('follow-up-text') as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByTestId('follow-up-message')).toBeNull();
    act(() => api.pushActivity(line(2, 'message', 'Make it blue', 'user')));
    await waitFor(() => expect(screen.queryByTestId('pending-message')).toBeNull());
    expect(screen.getByTestId('follow-up-message').textContent).toBe('Make it blue');
  });

  it('shows the latest step in place, and nothing once the turn is over', async () => {
    await show(chat('running'), [line(1, 'message', 'hai', 'user'), line(2, 'tool', 'Reading files')]);
    await waitFor(() => expect(screen.getByTestId('thinking').textContent).toBe('Reading files'));
    cleanup();
    await show(chat('review'), [line(1, 'message', 'hai', 'user'), line(2, 'message', 'Done it.')]);
    expect(screen.queryByTestId('thinking')).toBeNull();
    expect(screen.getByTestId('follow-up-send')).toBeTruthy();
  });
});

describe('Thinking… row', () => {
  it('shows a dot and the line only while the agent is thinking, with no agent mark', async () => {
    await show(chat('running'), [line(1, 'message', 'hai', 'user')]);
    const row = await screen.findByTestId('thinking');
    expect(row.querySelector('.status-dot')).toBeTruthy();
    expect(row.querySelector('[data-testid="agent-mark"]')).toBeNull();
    expect(row.textContent).toBe('Thinking…');
    cleanup();
    await show(chat('review'), [line(1, 'message', 'hai', 'user'), line(2, 'message', 'Done it.')]);
    expect(screen.queryByTestId('thinking')).toBeNull();
  });

  it('fades out once the reply starts streaming, then goes, and the message shows', async () => {
    await show(chat('running'), [line(1, 'message', 'hai', 'user')]);
    await screen.findByTestId('thinking');
    act(() => api.pushActivity(line(2, 'message', 'Here is the fix')));
    await waitFor(() => expect(screen.getByTestId('thinking').getAttribute('data-leaving')).toBe('true'));
    expect(screen.getByTestId('thinking').className).toContain('leaving');
    expect(screen.getByTestId('thinking').getAttribute('role')).toBeNull(); // no longer announced
    await waitFor(() => expect(screen.queryByTestId('thinking')).toBeNull(), { timeout: 1000 });
    expect(screen.getByText('Here is the fix')).toBeTruthy();
  });

  it('under prefers-reduced-motion: no fade', async () => {
    setReducedMotion(true);
    await show(chat('running'), [line(1, 'message', 'hai', 'user')]);
    await screen.findByTestId('thinking');
    act(() => api.pushActivity(line(2, 'message', 'Here is the fix')));
    await waitFor(() => expect(screen.queryByTestId('thinking')).toBeNull());
  });
});

describe('model menu (task chat)', () => {
  const radios = (menu: HTMLElement) => within(menu).getAllByRole('menuitemradio').map((o) => o.querySelector('.agent-picker-option-name')?.textContent);
  const optionNames = (list: HTMLElement) => within(list).getAllByRole('option').map((o) => o.textContent);

  it('a bare name shows the SDK description; a name that already has a version does not', () => {
    expect(modelRowDetail('Opus', 'Claude Opus 4.6')).toBe('Claude Opus 4.6');
    expect(modelRowDetail('Sonnet', 'Best for everyday tasks')).toBe('Best for everyday tasks');
    expect(modelRowDetail('Default model', 'Opus 4.6 · Most capable')).toBe('Opus 4.6 · Most capable');
    expect(modelRowDetail('Opus 4.6', 'Most capable')).toBeUndefined();
    expect(modelRowDetail('Haiku', 'Haiku')).toBeUndefined();
    expect(modelRowDetail('Haiku', '  ')).toBeUndefined();
    expect(catalogName('Opus', 'Opus 5.5 · Best for everyday, complex tasks · $4/$20 per Mtok')).toEqual({ label: 'Opus 5.5', detail: 'Best for everyday, complex tasks' });
    expect(catalogName('Default model', 'Use the default model (currently Opus 5.5) · $4/$20 per Mtok')).toEqual({ label: 'Default model', detail: 'Opus 5.5' });
    expect(catalogName('Opus 5.5', 'Best for everyday, complex tasks')).toEqual({ label: 'Opus 5.5' });
  });

  it('splitModels reads a version from the description when the name has none', () => {
    const M = [
      { id: null, label: 'Default' },
      { id: 'o46', label: 'Opus', description: 'Claude Opus 4.6' },
      { id: 'o45', label: 'Opus', description: 'Claude Opus 4.5' },
      { id: 's46', label: 'Sonnet', description: 'Sonnet 4.6' },
    ];
    expect(splitModels(M).main.map((m) => m.id)).toEqual([null, 'o46', 's46']);
    expect(splitModels(M).more.map((m) => m.id)).toEqual(['o45']);
  });

  it('splits the SDK list: newest of each family up front, older versions after', () => {
    const { main, more } = splitModels(SDK_MODELS);
    expect(main.map((m) => m.label)).toEqual(['Default', 'Opus 9.1', 'Sonnet 9.0', 'Haiku 9.0']);
    expect(more.map((m) => m.label)).toEqual(['Opus 8.7', 'Sonnet 8.6']);
  });

  it('splitModels: newest per family from the names at runtime; Auto and the kept (selected) model stay up front', () => {
    const M = [{ id: null, label: 'Default' }, { id: 'auto', label: 'Auto' },
      { id: 'o45', label: 'Claude Opus 4.5' }, { id: 'o41', label: 'Claude Opus 4.1' }, { id: 's45', label: 'Claude Sonnet 4.5' }, { id: 's4', label: 'Claude Sonnet 4' },
      { id: 'g51', label: 'GPT-5.1 Codex' }, { id: 'g5', label: 'GPT-5' }, { id: 'gem3', label: 'Gemini 3 Pro' }, { id: 'gem25', label: 'Gemini 2.5 Pro' },
      { id: 'gk4', label: 'Grok 4' }, { id: 'gk3', label: 'Grok 3' }, { id: 'c2', label: 'Composer 2' }, { id: 'c1', label: 'Composer 1' }];
    expect(splitModels(M).main.map((m) => m.label)).toEqual(['Default', 'Auto', 'Claude Opus 4.5', 'Claude Sonnet 4.5', 'GPT-5.1 Codex', 'Gemini 3 Pro', 'Grok 4', 'Composer 2']);
    expect(splitModels(M, 'o41').main.map((m) => m.id)).toContain('o41');
    expect(splitModels(M).more.map((m) => m.id)).toEqual(['o41', 's4', 'g5', 'gem25', 'gk3', 'c1']);
  });

  describe('collapsed model list', () => {
    const LONG = [{ id: null, label: 'Default' }, { id: 'auto', label: 'Auto' },
      { id: 'c2', label: 'Composer 2' }, { id: 'c1', label: 'Composer 1' }, { id: 'g51', label: 'GPT-5.1' }, { id: 'g5', label: 'GPT-5' }, { id: 'g4', label: 'GPT-4.1' }];
    const openCursor = async (model: string | null, models = LONG) => {
      api.respond('agents:models', ((r: { agentId: string }) => (r.agentId === 'cursor' ? models : SDK_MODELS)) as never);
      const d = chat('review', model);
      await show({ ...d, task: { ...d.task, agentId: 'cursor' } } as TaskDetail, []);
      fireEvent.click(screen.getByTestId('model-picker'));
      fireEvent.click(screen.getByTestId('model-picker-agent-cursor'));
      return screen.findByTestId('model-picker-sub-list');
    };
    const names = () => optionNames(screen.getByTestId('model-picker-sub-list'));

    it('shows the short list by default with "Show more models" at the bottom', async () => {
      await openCursor(null);
      await waitFor(() => expect(names()).toEqual(['Default model', 'Auto', 'Composer 2', 'GPT-5.1', 'Show more models']));
      expect(screen.getByTestId('model-picker-show-more').querySelector('svg')).toBeTruthy(); // Lucide chevron
    });

    it('expands in place and collapses again; the menu stays open; the state resets when the menu closes', async () => {
      await openCursor(null);
      fireEvent.click(await screen.findByTestId('model-picker-show-more'));
      expect(screen.getByTestId('model-picker-menu')).toBeTruthy();
      expect(names()).toEqual(['Default model', 'Auto', 'Composer 2', 'Composer 1', 'GPT-5.1', 'GPT-5', 'GPT-4.1', 'Show fewer']);
      fireEvent.click(screen.getByTestId('model-picker-show-fewer'));
      expect(names()).toEqual(['Default model', 'Auto', 'Composer 2', 'GPT-5.1', 'Show more models']);
      fireEvent.click(screen.getByTestId('model-picker-show-more'));
      fireEvent.keyDown(screen.getByTestId('model-picker-sub-list'), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByTestId('model-picker-menu')).toBeNull());
      fireEvent.click(screen.getByTestId('model-picker'));
      fireEvent.click(screen.getByTestId('model-picker-agent-cursor'));
      await screen.findByTestId('model-picker-show-more'); // collapsed again
    });

    it('keeps the selected older model visible in the short list', async () => {
      await openCursor('g4');
      await waitFor(() => expect(names()).toEqual(['Default model', 'Auto', 'Composer 2', 'GPT-5.1', 'GPT-4.1', 'Show more models']));
      expect(screen.getByTestId('model-picker-sub-option-g4').getAttribute('aria-selected')).toBe('true');
    });

    it('keeps "Show more models" on the short list when many families would push it down', async () => {
      await openCursor(null, [
        { id: null, label: 'Default' }, { id: 'auto', label: 'Auto' },
        { id: 'gk', label: 'Grok 4.7' }, { id: 'c25', label: 'Composer 2.5' }, { id: 'op', label: 'Claude Opus 5.6' },
        { id: 'gn', label: 'Gemini Neon' }, { id: 'gc', label: 'Gemini Carbon' }, { id: 'hk', label: 'Claude Haiku 5.5' },
      ]);
      await waitFor(() => expect(names()).toEqual(['Default model', 'Auto', 'Grok 4.7', 'Composer 2.5', 'Claude Opus 5.6', 'Show more models']));
    });

    it('keeps a selected model the short-list cap would otherwise hide', async () => {
      await openCursor('gc', [
        { id: null, label: 'Default' }, { id: 'auto', label: 'Auto' },
        { id: 'gk', label: 'Grok 4.7' }, { id: 'c25', label: 'Composer 2.5' }, { id: 'op', label: 'Claude Opus 5.6' },
        { id: 'gn', label: 'Gemini Neon' }, { id: 'gc', label: 'Gemini Carbon' },
      ]);
      await waitFor(() => expect(names()).toEqual(['Default model', 'Auto', 'Grok 4.7', 'Composer 2.5', 'Gemini Carbon', 'Show more models']));
    });

    it('has no "Show more models" row when nothing is hidden', async () => {
      await openCursor(null, [{ id: null, label: 'Default' }, { id: 'c2', label: 'Composer 2' }, { id: 'g51', label: 'GPT-5.1' }]);
      await waitFor(() => expect(names()).toEqual(['Default model', 'Composer 2', 'GPT-5.1']));
      expect(screen.queryByTestId('model-picker-show-more')).toBeNull();
      expect(screen.queryByTestId('model-picker-show-fewer')).toBeNull();
    });
  });

  it('the session agent is shown and selected when the chat has no model picked', async () => {
    await show(chat('review', null), []);
    const trigger = screen.getByTestId('model-picker');
    expect(trigger.dataset.agent).toBe('claude');
    expect(trigger.className).toContain('ui-btn'); // the shared Button
    fireEvent.click(trigger);
    const row = await screen.findByTestId('model-picker-agent-claude');
    expect(row.querySelector('.sel-dot')).toBeTruthy();
  });

  it('one card: one row per agent with its current model; the agent row opens its models beside the list', async () => {
    api.respond('tasks:set-agent-model', true);
    const picked: [string, string | null][] = [];
    const d = chat('review', 'opus');
    await show({ ...d, task: { ...d.task, effort: 'high' } } as TaskDetail, [], (a, m) => picked.push([a, m]));
    const trigger = screen.getByTestId('model-picker');
    await waitFor(() => expect(trigger.textContent).toBe('Opus 9.1 · High'));
    fireEvent.click(trigger);
    const menu = screen.getByTestId('model-picker-menu');
    const top = [...menu.querySelectorAll('[role^="menuitem"]')].map((e) => e.getAttribute('data-testid'));
    expect(top).toEqual(['model-picker-agent-claude']); // no models in the top level
    await waitFor(() => expect(screen.getByTestId('model-picker-agent-claude-value').textContent).toBe('Opus 9.1 · High'));
    expect(screen.getByTestId('model-picker-agent-claude').querySelector('.sel-dot')).toBeTruthy();
    expect(menu.textContent).not.toContain('Most capable'); // no descriptions

    fireEvent.click(screen.getByTestId('model-picker-agent-claude'));
    const sub = await screen.findByTestId('model-picker-sub');
    expect(menu.contains(sub)).toBe(true); // same card, agent list stays on the right
    expect(screen.getByTestId('model-picker-agent-claude')).toBeTruthy();
    expect(screen.getByTestId('model-picker-tab-model').getAttribute('aria-selected')).toBe('true');
    expect(optionNames(screen.getByTestId('model-picker-sub-list'))).toEqual(['Default modelRecommended', 'Opus 9.1', 'Sonnet 9.0', 'Haiku 9.0', 'Show more models']);
    expect(screen.getByTestId('model-picker-sub-option-opus').querySelector('.sel-dot')).toBeTruthy();
    expect(screen.getByTestId('model-picker-sub-option-opus').querySelector('[data-testid="agent-mark"]')).toBeNull();
    fireEvent.click(screen.getByTestId('model-picker-sub-option-sonnet'));
    expect(screen.queryByTestId('model-picker-menu')).toBeNull();
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'tasks:set-agent-model')?.req).toEqual({ taskId: 't1', agentId: 'claude', model: 'sonnet' }));
    expect(picked).toEqual([['claude', 'sonnet']]);
    expect(screen.getByTestId('model-picker').textContent).toBe('Sonnet 9.0'); // the effort was reset with the new model
  });

  it('the agent model page Effort tab lists the model levels; a model without levels says so', async () => {
    api.respond('tasks:set-effort', true);
    await show(chat('review', 'sonnet'), []);
    await waitFor(() => expect(screen.getByTestId('model-picker').textContent).toBe('Sonnet 9.0'));
    fireEvent.click(screen.getByTestId('model-picker'));
    fireEvent.click(screen.getByTestId('model-picker-agent-claude'));
    fireEvent.click(await screen.findByTestId('model-picker-tab-effort'));
    expect(optionNames(screen.getByTestId('model-picker-sub-list'))).toEqual(['Default', 'Lowfaster', 'Medium', 'High']);
    fireEvent.click(screen.getByTestId('model-picker-sub-option-medium'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'tasks:set-effort')?.req).toEqual({ taskId: 't1', effort: 'medium' }));
    expect(screen.getByTestId('model-picker').textContent).toBe('Sonnet 9.0 · Medium');

    cleanup();
    await show(chat('review', 'haiku'), []);
    await waitFor(() => expect(screen.getByTestId('model-picker').textContent).toBe('Haiku 9.0'));
    fireEvent.click(screen.getByTestId('model-picker'));
    fireEvent.click(screen.getByTestId('model-picker-agent-claude'));
    fireEvent.click(await screen.findByTestId('model-picker-tab-effort'));
    expect(screen.getByTestId('model-picker-no-effort').textContent).toBe('This model has no effort setting');
  });

  it('falls back to the built-in list when the SDK list cannot be fetched', async () => {
    api.respond('agents:models', [] as never);
    await show(chat('review', 'sonnet'), []);
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'agents:models')).toBe(true));
    expect(screen.getByTestId('model-picker').textContent).toBe('Sonnet');
  });

  it('shows a version the SDK put in the description under a short model name', async () => {
    const bare = [
      { id: null, label: 'Default', description: 'Opus 4.6 · Most capable' },
      { id: 'opus', label: 'Opus', description: 'Claude Opus 4.6' },
      { id: 'sonnet', label: 'Sonnet', description: 'Sonnet 4.6' },
      { id: 'haiku', label: 'Haiku', description: 'Haiku 4.5' },
    ];
    api.respond('agents:models', bare as never);
    await show(chat('review', 'opus'), []);
    fireEvent.click(screen.getByTestId('model-picker'));
    fireEvent.click(screen.getByTestId('model-picker-agent-claude'));
    const opus = await screen.findByTestId('model-picker-sub-option-opus');
    expect(opus.querySelector('.agent-picker-option-name')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Claude Opus 4.6');
    expect(screen.getByTestId('model-picker-sub-option-default').querySelector('.model-menu-detail')?.textContent).toBe('Opus 4.6');
    expect(screen.getByTestId('model-picker-sub-option-sonnet').querySelector('.agent-picker-option-name')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Sonnet 4.6');
  });

  /** Let the in-flight `agents:models` reply settle, so a fallback is marked provisional before a retry. */
  async function settleModels(): Promise<void> {
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'agents:models')).toBe(true));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  }

  it('does not keep a built-in fallback list: opening the menu fetches again', async () => {
    let n = 0;
    api.respond('agents:models', (() => { n += 1; return n === 1 ? MODELS : SDK_MODELS; }) as never);
    await show(chat('review', 'sonnet'), []);
    await settleModels();
    expect(screen.getByTestId('model-picker').textContent).toBe('Sonnet');
    fireEvent.click(screen.getByTestId('model-picker'));
    await waitFor(() => expect(screen.getByTestId('model-picker').textContent).toBe('Sonnet 9.0'));
    expect(api.calls.filter((c) => c.channel === 'agents:models')).toHaveLength(2);
  });

  it('does not keep a built-in fallback list: coming back online fetches again', async () => {
    let n = 0;
    api.respond('agents:models', (() => { n += 1; return n === 1 ? MODELS : SDK_MODELS; }) as never);
    await show(chat('review', 'sonnet'), []);
    await settleModels();
    expect(screen.getByTestId('model-picker').textContent).toBe('Sonnet');
    act(() => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(screen.getByTestId('model-picker').textContent).toBe('Sonnet 9.0'));
    expect(api.calls.filter((c) => c.channel === 'agents:models')).toHaveLength(2);
  });

  it('keyboard: ArrowDown opens; arrows move; → or Enter on an agent row opens its models and ← returns to the list; Enter picks; Esc closes to the composer; outside click closes', async () => {
    api.respond('tasks:set-agent-model', true);
    await show(chat('review', null), []);
    const trigger = screen.getByTestId('model-picker');
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'agents:models')).toBe(true));
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const menu = screen.getByTestId('model-picker-menu');
    await waitFor(() => expect(document.activeElement).toBe(menu));
    fireEvent.keyDown(menu, { key: 'ArrowDown' }); // the Claude Code row
    fireEvent.keyDown(menu, { key: 'ArrowRight' });
    const list = await screen.findByTestId('model-picker-sub-list');
    await waitFor(() => expect(document.activeElement).toBe(list));
    fireEvent.keyDown(list, { key: 'ArrowLeft' });
    expect(screen.getByTestId('model-picker-sub')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(menu));
    fireEvent.keyDown(menu, { key: 'Enter' }); // Enter on the agent row opens its models too
    const list2 = await screen.findByTestId('model-picker-sub-list');
    await waitFor(() => expect(document.activeElement).toBe(list2));
    fireEvent.keyDown(list2, { key: 'Home' }); // Default model
    fireEvent.keyDown(list2, { key: 'ArrowDown' }); // Opus
    fireEvent.keyDown(list2, { key: 'ArrowDown' }); // Sonnet
    fireEvent.keyDown(list2, { key: 'Enter' });
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'tasks:set-agent-model')?.req).toEqual({ taskId: 't1', agentId: 'claude', model: 'sonnet' }));
    expect(document.activeElement).toBe(document.querySelector('textarea[data-composer]'));

    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByTestId('model-picker-menu'), { key: 'Escape' });
    expect(screen.queryByTestId('model-picker-menu')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('textarea[data-composer]'));
    fireEvent.click(trigger);
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByTestId('model-picker-menu')).toBeNull());
  });

  it('a new chat starts on the Implementation agent (its default model) and a pick goes with the first message', async () => {
    api.respond('tasks:create', { ok: true, value: 't9' } as never);
    const ready = { availability: { status: 'ready', version: '1' }, auth: { mode: null, hasPastedKey: false, offersSignIn: false, signIn: { status: 'idle' }, offersAccount: true, offersAccountSession: true, cliSignedIn: true, subscriptionAllowed: true, subscriptionLoginCommand: null } };
    const agents = [
      { id: 'claude', displayName: 'Claude Code', mark: 'claude', models: MODELS, ...ready },
      { id: 'cursor', displayName: 'Cursor', mark: 'cursor', models: [{ id: null, label: 'Default' }], ...ready },
    ] as unknown as AgentView[];
    render(<ChatDraftView project={{ id: 'p1', name: 'shop' } as never} agents={agents} onStarted={() => {}} implementationAgentId="cursor" />);
    expect(screen.getByTestId('draft-perm-mode').textContent).toBe('Ask');
    const trigger = screen.getByTestId('draft-model');
    expect(trigger.dataset.agent).toBe('cursor');
    fireEvent.click(trigger);
    expect(screen.getByTestId('draft-model-agent-cursor').querySelector('.sel-dot')).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId('draft-model-menu'), { key: 'Escape' });
    fireEvent.change(screen.getByTestId('draft-composer'), { target: { value: 'hai' } });
    fireEvent.click(screen.getByTestId('draft-send'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'tasks:create')?.req).toMatchObject({ instruction: 'hai', agentId: 'cursor', model: null, effort: null }));

    cleanup(); api.calls.length = 0;
    render(<ChatDraftView project={{ id: 'p1', name: 'shop' } as never} agents={agents} onStarted={() => {}} implementationAgentId="cursor" />);
    fireEvent.click(screen.getByTestId('draft-model'));
    fireEvent.click(await screen.findByTestId('draft-model-agent-claude'));
    await waitFor(() => expect(screen.getByTestId('draft-model-sub-option-opus')).toBeTruthy());
    fireEvent.click(screen.getByTestId('draft-model-sub-option-opus'));
    expect(screen.getByTestId('draft-model').textContent).toBe('Opus 9.1');
    fireEvent.change(screen.getByTestId('draft-composer'), { target: { value: 'hai' } });
    fireEvent.click(screen.getByTestId('draft-send'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'tasks:create')?.req).toMatchObject({ agentId: 'claude', model: 'opus' }));
  });
});

describe('model menu across agents', () => {
  const READY = { availability: { status: 'ready', version: '1' }, auth: { mode: 'api-key' } };
  const AGENTS = [
    { id: 'claude', displayName: 'Claude Code', mark: 'claude', models: MODELS, ...READY },
    { id: 'cursor', displayName: 'Cursor', mark: 'cursor', models: [{ id: null, label: 'Default' }], ...READY },
  ] as unknown as AgentView[];
  const CURSOR_MODELS = [{ id: null, label: 'Default' }, { id: 'gpt-5', label: 'GPT-5' }];

  it('Cursor: a model without effort levels disables the Effort tab with a tooltip; one with levels lists them', async () => {
    const models = [
      { id: null, label: 'Default', effortUnsupported: true },
      { id: 'composer-2', label: 'Composer 2', effortUnsupported: true },
      { id: 'gpt-5', label: 'GPT-5', efforts: [{ id: 'reasoning=low', label: 'Low' }, { id: 'reasoning=high', label: 'High' }] },
    ];
    api.respond('agents:list', AGENTS);
    api.respond('agents:models', ((r: { agentId: string }) => (r.agentId === 'cursor' ? models : SDK_MODELS)) as never);
    api.respond('tasks:set-agent-model', true);
    await show(chat('review'), []);
    fireEvent.click(screen.getByTestId('model-picker'));
    fireEvent.click(await screen.findByTestId('model-picker-agent-cursor'));
    await waitFor(() => expect(screen.getByTestId('model-picker-sub-list').dataset.agent).toBe('cursor'));
    const tab = screen.getByTestId('model-picker-tab-effort');
    await waitFor(() => expect(tab.getAttribute('aria-disabled')).toBe('true'));
    expect(tab.getAttribute('title')).toBe('Effort isn’t available for this model');
    fireEvent.click(tab);
    expect(screen.getByTestId('model-picker-tab-model').getAttribute('aria-selected')).toBe('true'); // stays on Model
    expect(screen.queryByTestId('model-picker-no-effort')).toBeNull(); // no empty levels
    expect(screen.getByTestId('model-picker-sub-option-composer-2')).toBeTruthy();

    // Claude keeps its tab as is.
    fireEvent.click(screen.getByTestId('model-picker-agent-claude'));
    await waitFor(() => expect(screen.getByTestId('model-picker-sub-list').dataset.agent).toBe('claude'));
    expect(screen.getByTestId('model-picker-tab-effort').getAttribute('aria-disabled')).toBeNull();
  });

  it('lists one row per agent; a Cursor model from its model page switches the next message', async () => {
    api.respond('agents:list', AGENTS);
    api.respond('agents:models', ((r: { agentId: string }) => (r.agentId === 'cursor' ? CURSOR_MODELS : SDK_MODELS)) as never);
    api.respond('tasks:set-agent-model', true);
    await show(chat('review'), []);
    fireEvent.click(screen.getByTestId('model-picker'));
    const list = await screen.findByTestId('model-picker-menu');
    const top = [...list.querySelectorAll('[role^="menuitem"]')].map((e) => e.getAttribute('data-testid'));
    expect(top).toEqual(['model-picker-agent-claude', 'model-picker-agent-cursor']);
    expect(screen.queryByTestId('model-picker-agent-cursor-value')).toBeNull();
    expect(screen.queryByTestId('model-picker-agent-claude-value')).toBeNull();
    fireEvent.click(screen.getByTestId('model-picker-agent-cursor'));
    await waitFor(() => expect(screen.getByTestId('model-picker-sub-list').dataset.agent).toBe('cursor'));
    await waitFor(() => expect(screen.getByTestId('model-picker-sub-option-gpt-5')).toBeTruthy());
    fireEvent.click(screen.getByTestId('model-picker-agent-claude'));
    await waitFor(() => expect(screen.getByTestId('model-picker-sub-list').dataset.agent).toBe('claude'));
    fireEvent.click(screen.getByTestId('model-picker-agent-cursor'));
    fireEvent.click(await screen.findByTestId('model-picker-sub-option-gpt-5'));
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'tasks:set-agent-model')).toBe(true));
    expect(api.calls.find((c) => c.channel === 'tasks:set-agent-model')!.req).toEqual({ taskId: 't1', agentId: 'cursor', model: 'gpt-5' });
  });

  it('picking the original agent after a pending switch cancels the switch', async () => {
    api.respond('agents:list', AGENTS);
    api.respond('tasks:set-agent-model', true);
    const d = chat('review', 'gpt-5');
    const runs = d.runs.map((r) => ({ ...r, ran: { agentId: 'claude', agentName: 'Claude Code', agentMark: 'claude', model: null } }));
    await show({ ...d, runs, task: { ...d.task, agentId: 'cursor', agentSwitch: { from: 'claude' } } } as unknown as TaskDetail, []);
    fireEvent.click(screen.getByTestId('model-picker'));
    fireEvent.click(await screen.findByTestId('model-picker-agent-claude'));
    fireEvent.click(await screen.findByTestId('model-picker-sub-option-default'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'tasks:set-agent-model')?.req).toEqual({ taskId: 't1', agentId: 'claude', model: null }));
  });

  it.each(['queued', 'running', 'needs-decision'] as const)('is locked while the reply is %s', async (status) => {
    api.respond('agents:list', AGENTS);
    const d = chat('running');
    await show({ ...d, task: { ...d.task, state: { ...d.task.state, status } } } as TaskDetail, [line(1, 'message', 'hai', 'user')]);
    const trigger = screen.getByTestId('model-picker') as HTMLButtonElement;
    expect(trigger.disabled).toBe(true);
    expect(trigger.getAttribute('title')).toBe('You can change the model when the reply finishes');
    fireEvent.click(trigger);
    expect(screen.queryByTestId('model-picker-menu')).toBeNull();
    expect(api.calls.some((c) => c.channel === 'tasks:set-agent-model')).toBe(false);
  });

  it('labels each reply with the agent and model that ran it', async () => {
    const d = chat('review');
    const runs = [
      { ...d.runs[0]!, ran: { agentId: 'claude' as AgentView['id'], agentName: 'Claude Code', agentMark: 'claude' as const, model: 'sonnet' } },
      { ...d.runs[1]!, ran: { agentId: 'cursor' as AgentView['id'], agentName: 'Cursor', agentMark: 'cursor' as const, model: 'gpt-5' } },
    ];
    const r1 = { ...line(1, 'message', 'First answer'), runId: 'r1' } as ActivityEntry;
    await show({ ...d, runs } as TaskDetail, [r1, line(2, 'message', 'next', 'user'), line(3, 'message', 'Second answer')]);
    const labels = await screen.findAllByTestId('ran-with');
    expect(labels.map((l) => l.textContent)).toEqual(['Ran on Claude Code · sonnet', 'Ran on Cursor · gpt-5']);
  });
});
