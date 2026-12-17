import { errorCategoryOf } from '../../adapters/cursor-cli/cursor-adapter';
import { describe, expect, it, vi } from 'vitest';
import type { AgentRunReport, ModelOption } from '../../core/types/adapter';
import type { AgentId, AgentSessionRef, RunId } from '../../core/types/primitives';
import { RunOrchestrator } from '../orchestrator/run-orchestrator';
import { buildClassifierPrompt, classify, classifyByRules, heavySignal, parseClassification, type ClassifierSignals } from './classifier';
import {
  chatSummary, decideNext, failoverReasonOf, failoverSeed, needsEscalation, planTurn, resolveClaudeModel, type TurnState,
} from './routing';
import { implementationAgent } from '../../shared/routing/implementation-agent';

const CLAUDE_ID = 'claude-code' as AgentId;
const CURSOR_ID = 'cursor-cli' as AgentId;

const calm: ClassifierSignals = { filesReferenced: 0, lastRunErrored: false, testsFailed: false, previousEscalated: false, conversationLength: 0 };
const ref = 'sess-1' as AgentSessionRef;
const rep = (outcome: AgentRunReport['outcome'], finalMessage: string | null = 'Done.', sessionRef: AgentSessionRef | null = ref): AgentRunReport =>
  ({ outcome, sessionRef, finalMessage, usage: null, claimedTouchedPaths: [] });

describe('classifier: model output', () => {
  it('parses strict JSON, also inside a ```json fence', () => {
    expect(parseClassification('{"tier":"heavy","reason":"big refactor"}')).toEqual({ tier: 'heavy', reason: 'big refactor' });
    expect(parseClassification('```json\n{"tier":"light","reason":"question"}\n```')).toEqual({ tier: 'light', reason: 'question' });
  });
  it('rejects anything else', () => {
    for (const bad of [null, '', 'heavy', '{"tier":"huge","reason":"x"}', '{"tier":"light"}', 'Sure! {"tier":"light","reason":"x"}', '[1]', '{not json}']) {
      expect(parseClassification(bad)).toBeNull();
    }
  });
  it('uses the model answer when it is valid', async () => {
    const ask = vi.fn(async () => '{"tier":"light","reason":"simple question"}');
    expect(await classify('Refactor the whole app', calm, ask)).toEqual({ tier: 'light', reason: 'simple question', source: 'model' });
    expect(ask).toHaveBeenCalledOnce();
  });
  it('invalid output falls back to the rules', async () => {
    const c = await classify('Refactor the data layer across all services', calm, async () => 'I think it is heavy');
    expect(c).toMatchObject({ tier: 'heavy', source: 'rules' });
  });
  it('error and null fall back to the rules', async () => {
    expect((await classify('What does this do?', calm, async () => { throw new Error('boom'); })).source).toBe('rules');
    expect((await classify('What does this do?', calm, async () => null)).source).toBe('rules');
  });
  it('timeout (3 s default, shorter here) falls back to the rules', async () => {
    vi.useFakeTimers();
    try {
      const p = classify('What does this do?', calm, () => new Promise(() => {}), 3_000);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await p).toMatchObject({ tier: 'light', source: 'rules' });
    } finally { vi.useRealTimers(); }
  });
  it('Claude not connected (no ask): rules only, nothing asked', async () => {
    expect(await classify('Add sorting to the orders table', calm, null)).toMatchObject({ tier: 'normal', source: 'rules' });
  });
  it('prompt carries ~10 examples per tier, the signals and the strict format', () => {
    const p = buildClassifierPrompt('Fix it', { ...calm, testsFailed: true, conversationLength: 4 });
    expect(p.match(/^- /gm)!.length).toBeGreaterThanOrEqual(30);
    expect(p).toContain('tests or build failed last run: yes');
    expect(p).toContain('conversation turns so far: 4');
    expect(p).toContain('{"tier":"light"|"normal"|"heavy","reason"');
  });
});

describe('classifier: rules', () => {
  it('keywords', () => {
    expect(classifyByRules('Explain what this regex does', calm).tier).toBe('light');
    expect(classifyByRules('Add a dark-mode toggle to settings', calm).tier).toBe('normal');
    expect(classifyByRules('Migrate the project from webpack to vite', calm).tier).toBe('heavy');
  });
  it('signals', () => {
    expect(classifyByRules('Add a toggle', { ...calm, filesReferenced: 9 }).tier).toBe('heavy');
    expect(classifyByRules('Why is this failing?', { ...calm, testsFailed: true }).tier).toBe('normal');
    expect(classifyByRules('Fix the form', { ...calm, lastRunErrored: true, previousEscalated: true }).tier).toBe('heavy');
  });
});

describe('classifier: design-first and multi-screen builds are heavy', () => {
  const LIVE = 'demoフォルダに、ログイン画面とダッシュボード画面がある小さなWebアプリを設計して実装して。画面の構成とファイル構成を先に考えてから作って';
  it('the live request: heavy by the rules (the model timed out live) and when the model says normal', async () => {
    expect(classifyByRules(LIVE, calm)).toMatchObject({ tier: 'heavy', source: 'rules' });
    expect(await classify(LIVE, calm, async () => '{"tier":"normal","reason":"small app"}')).toMatchObject({ tier: 'heavy', source: 'model' });
    expect(await classify(LIVE, calm, async () => null)).toMatchObject({ tier: 'heavy', source: 'rules' });
  });
  it('the prompt states the rule and carries the live request as a heavy example', () => {
    const p = buildClassifierPrompt('x', calm);
    expect(p).toContain('Always heavy: the request asks to design, plan or think through the structure first');
    expect(p.slice(p.indexOf('heavy:\n- '))).toContain(LIVE);
  });
  it('design first / plan first, English and Japanese', () => {
    for (const t of [
      'Design the screens and the file layout first, then build it',
      'Plan the data model before you implement anything',
      'Plan it and then implement the settings page',
      'ToDoアプリを設計して実装して',
      'まず構成を考えてから作って',
      'ファイル構成を先に決めてから実装して',
    ]) expect(heavySignal(t), t).not.toBeNull();
  });
  it('several screens / an app from scratch, English and Japanese', () => {
    for (const t of [
      'Build a small web app with a login screen and a dashboard page',
      'Create three pages for the shop: list, detail and cart',
      'Make a blog from scratch',
      'ログイン画面とダッシュボード画面を作って',
      '複数の画面があるアプリを作って',
      '一からWebサイトを作って',
    ]) expect(classifyByRules(t, calm).tier, t).toBe('heavy');
  });
  it('ordinary and small requests stay where they were', () => {
    expect(classifyByRules('README.mdの誤字があれば教えて', calm).tier).not.toBe('heavy');
    expect(classifyByRules('demoフォルダにhello.htmlを作って', calm).tier).toBe('normal');
    expect(classifyByRules('Add a loading spinner to the profile page', calm).tier).toBe('normal');
    expect(classifyByRules('Add a dark-mode toggle to the settings page', calm).tier).toBe('normal');
    expect(classifyByRules('ボタンのラベルを変更して', calm).tier).toBe('normal');
  });
});

describe('routing: tier → model', () => {
  const listed: ModelOption[] = [{ id: null, label: 'Default' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }, { id: 'haiku', label: 'Haiku' }];
  it('Claude: light haiku, normal sonnet, heavy plan opus → implement sonnet', () => {
    expect(planTurn(true, 'light', null, listed)).toEqual({ model: 'haiku', planModel: null, routed: true });
    expect(planTurn(true, 'normal', null, listed)).toEqual({ model: 'sonnet', planModel: null, routed: true });
    expect(planTurn(true, 'heavy', null, listed)).toEqual({ model: 'sonnet', planModel: 'opus', routed: true });
  });
  it('Claude: uses the SDK list ids, else the CLI aliases', () => {
    const full: ModelOption[] = [{ id: null, label: 'Default' }, { id: 'claude-haiku-5-5', label: 'Haiku' }, { id: 'claude-opus-5-5', label: 'Opus' }];
    expect(resolveClaudeModel('haiku', full)).toBe('claude-haiku-5-5');
    expect(resolveClaudeModel('sonnet', full)).toBe('sonnet'); // not listed → alias
    expect(planTurn(true, 'heavy', null, null)).toEqual({ model: 'sonnet', planModel: 'opus', routed: true });
    // Ambiguous (two opus rows): alias, never a guess.
    expect(resolveClaudeModel('opus', [{ id: 'claude-opus-4', label: 'a' }, { id: 'claude-opus-5', label: 'b' }])).toBe('opus');
  });
  it('Cursor: its own default for every tier', () => {
    for (const t of ['light', 'normal', 'heavy'] as const) expect(planTurn(false, t, null, [{ id: 'gpt-x', label: 'x' }])).toEqual({ model: null, planModel: null, routed: false });
  });
  it('a model set on the chat always wins', () => {
    expect(planTurn(true, 'heavy', 'claude-opus-5-5', null)).toEqual({ model: 'claude-opus-5-5', planModel: null, routed: false });
    expect(planTurn(false, 'light', 'composer-2', null)).toEqual({ model: 'composer-2', planModel: null, routed: false });
  });
});

describe('routing: escalation and failover', () => {
  const base = (over: Partial<TurnState> = {}): TurnState => ({
    agentId: CLAUDE_ID, tier: 'light', plan: planTurn(true, 'light', null, null), planning: false, escalated: false, failedOver: false, ...over,
  });
  const ctx = { stopped: false, connected: [CLAUDE_ID, CURSOR_ID] };

  it('escalates one tier when the run says it cannot complete or tests fail', () => {
    expect(decideNext(base(), rep({ kind: 'completed' }, "I couldn't complete the change."), ctx)).toEqual({ kind: 'escalate', tier: 'normal' });
    expect(decideNext(base({ tier: 'normal', plan: planTurn(true, 'normal', null, null) }), rep({ kind: 'completed' }, 'The tests still fail in auth.spec.ts.'), ctx)).toEqual({ kind: 'escalate', tier: 'heavy' });
    expect(needsEscalation(rep({ kind: 'completed' }, 'Done. All tests pass.'))).toBe(false);
  });
  it('at most one escalation per turn', () => {
    expect(decideNext(base({ escalated: true, tier: 'normal' }), rep({ kind: 'completed' }, 'Build failed again.'), ctx)).toEqual({ kind: 'stop' });
  });
  it('no escalation at heavy, on Cursor, or with an explicit chat model', () => {
    const fail = rep({ kind: 'completed' }, 'Tests are failing.');
    expect(decideNext(base({ tier: 'heavy', plan: planTurn(true, 'heavy', null, null) }), fail, ctx).kind).toBe('stop');
    expect(decideNext(base({ agentId: CURSOR_ID, plan: planTurn(false, 'light', null, null) }), fail, ctx).kind).toBe('stop');
    expect(decideNext(base({ plan: planTurn(true, 'light', 'haiku', null) }), fail, ctx).kind).toBe('stop');
  });
  it('plan step → implement with the written plan', () => {
    expect(decideNext(base({ planning: true, tier: 'heavy' }), rep({ kind: 'completed' }, '1. Change a.ts\n2. Test'), ctx)).toEqual({ kind: 'implement', plan: '1. Change a.ts\n2. Test' });
  });
  it('fails over on usage limit, auth error or crash, to the other connected agent, once', () => {
    for (const o of [{ kind: 'agent-error', category: 'rate-limit', message: '' }, { kind: 'agent-error', category: 'quota', message: '' }, { kind: 'agent-error', category: 'auth', message: '' }, { kind: 'crashed', exitCode: 1 }] as const) {
      expect(decideNext(base(), rep(o), ctx)).toEqual({ kind: 'failover', agentId: CURSOR_ID });
    }
    expect(decideNext(base({ failedOver: true }), rep({ kind: 'crashed', exitCode: 1 }), ctx)).toEqual({ kind: 'stop' });
    expect(decideNext(base(), rep({ kind: 'crashed', exitCode: 1 }), { stopped: false, connected: [CLAUDE_ID] })).toEqual({ kind: 'stop' });
    // A tool failure is not a failover reason (it may escalate instead).
    expect(decideNext(base(), rep({ kind: 'agent-error', category: 'tool-failure', message: '' }), ctx)).toEqual({ kind: 'escalate', tier: 'normal' });
  });
  it('Cursor quota (the live usage-limit error) fails over to Claude with the handoff, and never loops', () => {
    const quota = rep({ kind: 'agent-error', category: errorCategoryOf({ message: "Increase limits for faster responses You're out of usage. Switch to Auto, or ask your admin to increase your limit to continue.", code: null }), message: 'out of usage' });
    const onCursor = base({ agentId: CURSOR_ID, plan: planTurn(false, 'light', null, null) });
    expect(decideNext(onCursor, quota, { stopped: false, connected: [CLAUDE_ID, CURSOR_ID] })).toEqual({ kind: 'failover', agentId: CLAUDE_ID });
    expect(failoverReasonOf(quota.outcome)).toBe('usage-limit');
    // The failover session starts from the handoff: task, chat summary, files changed and this request.
    const seed = failoverSeed('Create hello.html', 'user: create hello.html', 'show Hello World large', { files: ['demo/hello.html'] });
    expect(seed).toContain('show Hello World large');
    expect(seed).toContain('demo/hello.html');
    // No retry loop: quota never escalates or re-runs the same agent; after one failover it stops.
    expect(decideNext(onCursor, quota, { stopped: false, connected: [CURSOR_ID] })).toEqual({ kind: 'stop' });
    expect(decideNext({ ...onCursor, agentId: CLAUDE_ID, failedOver: true }, quota, { stopped: false, connected: [CLAUDE_ID, CURSOR_ID] })).toEqual({ kind: 'stop' });
    expect(needsEscalation(quota)).toBe(false);
  });
  it('stop / cancel / question for the user: nothing more', () => {
    expect(decideNext(base(), rep({ kind: 'crashed', exitCode: 1 }), { ...ctx, stopped: true })).toEqual({ kind: 'stop' });
    expect(decideNext(base(), rep({ kind: 'cancelled' }), ctx)).toEqual({ kind: 'stop' });
    expect(decideNext(base(), rep({ kind: 'asked-user', question: 'Which?' }), ctx)).toEqual({ kind: 'stop' });
  });
  it('the failover session is fresh and seeded with the task, a summary and the request', () => {
    const summary = chatSummary([
      { kind: 'message', source: 'user', text: 'Add login' },
      { kind: 'tool', source: 'agent-stream', text: 'Editing a.ts' },
      { kind: 'message', source: 'agent-stream', text: 'Added the form.' },
    ]);
    expect(summary).toBe('User: Add login\nAgent: Added the form.');
    const seed = failoverSeed('Add login', summary, 'Now add a logout button');
    expect(seed).toContain('Task: Add login');
    expect(seed).toContain('Conversation so far (summary): User: Add login');
    expect(seed).toContain('Current request: Now add a logout button');
  });
  it('the run record carries the agent that runs now (not only the task)', async () => {
    const runs = new Map<string, Record<string, unknown>>([['r1', { id: 'r1', agentId: CLAUDE_ID, startedWith: { model: 'haiku', agentVersion: '1' } }]]);
    const tx = { runs: { get: (id: string) => runs.get(id), put: (r: Record<string, unknown>) => { runs.set(r.id as string, r); return { ok: true }; }, revisionOf: () => 1 } };
    const self = { d: { uow: { write: (f: (t: unknown) => unknown) => Promise.resolve(f(tx)) } } };
    await (RunOrchestrator.prototype as unknown as { setRunAgent(this: unknown, r: RunId, a: AgentId, m: string | null): Promise<void> }).setRunAgent.call(self, 'r1' as RunId, CURSOR_ID, null);
    expect(runs.get('r1')).toMatchObject({ agentId: CURSOR_ID, startedWith: { model: null, agentVersion: '1' } });
  });
});

describe('Settings → Implementation agent default', () => {
  it('one agent connected: that agent, fixed', () => {
    expect(implementationAgent(null, ['claude-code'])).toEqual({ agentId: 'claude-code', fixed: true });
    expect(implementationAgent('cursor-cli', ['claude-code'])).toEqual({ agentId: 'claude-code', fixed: true });
  });
  it('both connected: the first by default, the saved choice when set', () => {
    expect(implementationAgent(null, ['claude-code', 'cursor-cli'])).toEqual({ agentId: 'claude-code', fixed: false });
    expect(implementationAgent('cursor-cli', ['claude-code', 'cursor-cli'])).toEqual({ agentId: 'cursor-cli', fixed: false });
  });
  it('none connected: nothing to pick', () => {
    expect(implementationAgent('cursor-cli', [])).toEqual({ agentId: null, fixed: true });
  });
});
