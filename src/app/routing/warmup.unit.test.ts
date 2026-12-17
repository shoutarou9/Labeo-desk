// Routing warm-up: one shared readiness check (probe + auth, no tokens), cached for the session; the classifier's 3 s
// budget covers the haiku call only; the model list is read from cache and never awaited by a turn.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter, ModelOption } from '../../core/types/adapter';
import type { AgentId, TaskId } from '../../core/types/primitives';
import { CLAUDE_AUTH_MODES } from '../../adapters/claude-code/capabilities';
import { RunOrchestrator } from '../orchestrator/run-orchestrator';
import { planTurn } from './routing';

const CLAUDE_ID = 'claude-code' as AgentId;

const READY = { status: 'ready', version: '2.1.0', executable: 'C:\\bin\\claude.exe', auth: { kind: 'signed-in', method: 'subscription-login' }, capabilities: {} };
const MODELS: ModelOption[] = [{ id: null, label: 'Default' }, { id: 'claude-haiku-5-5', label: 'Haiku' }, { id: 'claude-sonnet-5-5', label: 'Sonnet' }, { id: 'claude-opus-5-5', label: 'Opus' }];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup(o: { probeMs?: number; askMs?: number; ask?: () => Promise<string>; listModels?: () => Promise<readonly ModelOption[]>; models?: readonly ModelOption[]; auth?: { kind: string; loginHint?: string; method?: string } } = {}) {
  let choice: unknown = null; // nothing chosen in Labeo + CLI signed in → runs with the CLI login
  const probe = vi.fn(async () => { if (o.probeMs) await sleep(o.probeMs); return { ...READY, ...(o.auth ? { auth: o.auth } : {}) }; });
  const ask = vi.fn(o.ask ?? (async () => { if (o.askMs) await sleep(o.askMs); return '{"tier":"light","reason":"question"}'; }));
  const listModels = vi.fn(o.listModels ?? (async () => MODELS));
  const adapter = { id: CLAUDE_ID, authModes: CLAUDE_AUTH_MODES, models: o.models ?? [], probe, ask, listModels } as unknown as AgentAdapter;
  const orch = new RunOrchestrator({
    adapters: { get: (id: AgentId) => (id === CLAUDE_ID ? adapter : null) },
    hosts: { create: async () => ({ log: () => {} }) },
    credentials: { authFor: () => choice },
    allowPendingAuthModes: false,
    routing: { agentIds: [CLAUDE_ID] },
  } as never);
  return { orch, probe, ask, listModels, setChoice: (c: unknown) => { choice = c; } };
}
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

afterEach(() => { vi.useRealTimers(); });

describe('warm-up', () => {
  it('runs once and is shared by concurrent callers', async () => {
    const { orch, probe } = setup({ probeMs: 20 });
    const [a, b, c] = await Promise.all([orch.warmUp(CLAUDE_ID), orch.warmUp(CLAUDE_ID), orch.ask(CLAUDE_ID, 'x')]);
    expect(a).toBe(b);
    expect(a).not.toBeNull();
    expect(c).toContain('light');
    await orch.listModels(CLAUDE_ID); // the background model fetch reuses the same check
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('ask() skips the CLI check when the cache is warm', async () => {
    const { orch, probe, ask } = setup();
    await orch.warmUp(CLAUDE_ID);
    await orch.ask(CLAUDE_ID, 'a');
    await orch.ask(CLAUDE_ID, 'b');
    expect(probe).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('re-checks after a connection change (settings / sign in or out)', async () => {
    const { orch, probe, setChoice } = setup();
    await orch.ask(CLAUDE_ID, 'a');
    setChoice({ mode: 'subscription-login' }); // the user's auth choice changed
    await orch.ask(CLAUDE_ID, 'b');
    expect(probe).toHaveBeenCalledTimes(2);
    orch.invalidateAgent(CLAUDE_ID); // explicit sign-out / key change from Settings
    await orch.ask(CLAUDE_ID, 'c');
    expect(probe).toHaveBeenCalledTimes(3);
  });

  it('re-checks after a CLI-not-found / spawn error, not after an ordinary failure', async () => {
    let fail: Error | null = new Error('spawn claude ENOENT');
    const { orch, probe } = setup({ ask: async () => { if (fail) throw fail; return '{}'; } });
    expect(await orch.ask(CLAUDE_ID, 'a')).toBeNull();
    await orch.ask(CLAUDE_ID, 'b');
    expect(probe).toHaveBeenCalledTimes(2);
    fail = new Error('overloaded');
    await orch.ask(CLAUDE_ID, 'c');
    await orch.ask(CLAUDE_ID, 'd');
    expect(probe).toHaveBeenCalledTimes(3); // only the re-check after ENOENT
  });

  it('the 3 s timeout covers only the haiku call, not the CLI check', async () => {
    vi.useFakeTimers();
    const slowCheck = setup({ probeMs: 5_000, askMs: 1_000 });
    const p = slowCheck.orch.ask(CLAUDE_ID, 'x', 3_000);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await p).toContain('light'); // 5 s check + 1 s call: still answered

    const slowCall = setup({ askMs: 4_000 });
    const q = slowCall.orch.ask(CLAUDE_ID, 'x', 3_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await q).toBeNull(); // the call itself took longer than 3 s
  });

  it('the classifier result comes from the model even when the cold check is slow', async () => {
    vi.useFakeTimers();
    const { orch } = setup({ probeMs: 5_000, askMs: 500 });
    const task = { id: 't1' as TaskId, instruction: 'What does this function do?', model: null, runIds: [] };
    const routeTurn = (orch as unknown as { routeTurn(t: unknown, n: unknown, a: AgentId, p: null): Promise<{ source: string; tier: string; classifierMs: number }> }).routeTurn.bind(orch);
    const r = routeTurn(task, { kind: 'first' }, CLAUDE_ID, null);
    await vi.advanceTimersByTimeAsync(6_000);
    const route = await r;
    expect(route).toMatchObject({ source: 'model', tier: 'light' });
    expect(route.classifierMs).toBeLessThan(3_000); // latency of the classification itself, check excluded
  });
});

describe('model list off the hot path', () => {
  it('routing uses aliases while the list is not ready, without waiting', async () => {
    const { orch } = setup({ listModels: () => new Promise(() => {}) }); // never arrives
    expect(orch.cachedModels(CLAUDE_ID)).toBeNull();
    expect(planTurn(true, 'heavy', null, orch.cachedModels(CLAUDE_ID))).toEqual({ model: 'sonnet', planModel: 'opus', routed: true });
  });
  it('a failed fetch is not cached as a fresh list, and the next call tries again', async () => {
    const builtin: ModelOption[] = [{ id: null, label: 'Default' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }, { id: 'haiku', label: 'Haiku' }];
    let n = 0;
    const { orch, listModels } = setup({
      models: builtin,
      listModels: async () => { n += 1; if (n === 1) throw new Error('timed out listing Claude models'); return MODELS; },
    });
    await orch.warmUp(CLAUDE_ID);
    expect(await orch.listModels(CLAUDE_ID)).toEqual(builtin);
    expect(orch.cachedModels(CLAUDE_ID)).toBeNull();
    const afterFail = listModels.mock.calls.length;
    expect(await orch.listModels(CLAUDE_ID)).toEqual(MODELS);
    expect(listModels.mock.calls.length).toBe(afterFail + 1);
    expect(orch.cachedModels(CLAUDE_ID)).toEqual(MODELS);
  });

  it('lists models when the CLI is installed but Labeo has no login (auth status says signed out)', async () => {
    const { orch, listModels } = setup({ auth: { kind: 'signed-out', loginHint: 'claude auth login' } });
    expect(await orch.warmUp(CLAUDE_ID)).toBeNull();
    expect(await orch.listModels(CLAUDE_ID)).toEqual(MODELS);
    expect(listModels).toHaveBeenCalled();
  });

  it('routing uses the cached list once the warm-up fetched it', async () => {
    const { orch, listModels } = setup();
    await orch.warmUp(CLAUDE_ID);
    await flush();
    expect(listModels).toHaveBeenCalledTimes(1);
    expect(orch.cachedModels(CLAUDE_ID)).toEqual(MODELS);
    expect(planTurn(true, 'light', null, orch.cachedModels(CLAUDE_ID))).toMatchObject({ model: 'claude-haiku-5-5' });
  });
});
