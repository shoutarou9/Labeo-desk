import { describe, expect, it } from 'vitest';
import type { AdapterHost, SpawnSpec, SupervisedProcess } from '../../core/types/adapter';
import type { AbsolutePath, AgentSessionRef, ContentHash, IsoTimestamp, RuleId, RunId, SecretRef } from '../../core/types/primitives';
import type { ResolvedRuleBundle } from '../../core/types/rules';
import { createCodexAdapter } from './codex-adapter';
import { parseLoginStatus, probeCodex } from './probe';
import { materializeCodexRules } from './rules';
import { codexModelOptions } from './models';
import { CODEX_CAPABILITIES } from './capabilities';

const EXE = 'C:\\codex\\codex.exe' as AbsolutePath;
const KEY = 'sk-test-secret' as SecretRef;

class Lines implements AsyncIterable<string> {
  private items: string[] = [];
  private waiters: ((r: IteratorResult<string>) => void)[] = [];
  private closed = false;
  push(v: unknown) { this.pushRaw(JSON.stringify(v)); }
  pushRaw(v: string) {
    if (this.closed) return;
    const w = this.waiters.shift();
    if (w) w({ value: v, done: false });
    else this.items.push(v);
  }
  close() { this.closed = true; for (const w of this.waiters.splice(0)) w({ value: undefined as never, done: true }); }
  [Symbol.asyncIterator](): AsyncIterator<string> {
    return { next: () => {
      const v = this.items.shift();
      if (v !== undefined) return Promise.resolve({ value: v, done: false });
      if (this.closed) return Promise.resolve({ value: undefined as never, done: true });
      return new Promise((r) => this.waiters.push(r));
    } };
  }
}

function proc(onWrite: (msg: Record<string, unknown>, p: Fake) => void): Fake {
  return new Fake(onWrite);
}

class Fake implements SupervisedProcess {
  readonly pid = 1;
  readonly stdoutLines: Lines;
  readonly stderrLines = new Lines();
  readonly exited: Promise<{ exitCode: number | null }>;
  readonly spec: SpawnSpec;
  private resolveExit!: (v: { exitCode: number | null }) => void;
  private code: number | null | undefined;
  constructor(private readonly onWrite: (msg: Record<string, unknown>, p: Fake) => void, spec?: SpawnSpec) {
    this.spec = spec ?? ({} as SpawnSpec);
    this.stdoutLines = new Lines();
    this.exited = new Promise((r) => { this.resolveExit = r; });
  }
  bind(spec: SpawnSpec): this { (this as { spec: SpawnSpec }).spec = spec; return this; }
  async write(data: string) {
    for (const line of data.split('\n').filter(Boolean)) {
      try { this.onWrite(JSON.parse(line) as Record<string, unknown>, this); } catch { /* exec writes the prompt, not JSON */ }
    }
  }
  closeStdin() {}
  async kill() { this.end(null); }
  end(code: number | null) {
    if (this.code !== undefined) return;
    this.code = code;
    this.stdoutLines.close();
    this.resolveExit({ exitCode: code });
  }
}

function host(spawns: SpawnSpec[], make: (spec: SpawnSpec) => Fake): AdapterHost {
  return {
    async resolveExecutable() { return EXE; },
    spawn(spec) { spawns.push(spec); return make(spec); },
    async exec() { return { exitCode: 0, stdout: '', stderr: '' }; },
    async openConsole() { return true; },
    log() {},
    spawnNodeWorker: () => { throw new Error('unused'); },
    now: () => '2026-12-17T00:00:00.000Z' as IsoTimestamp,
  };
}

const bundle = { sources: [], rules: [], directives: [], hash: 'h' as ContentHash } as unknown as ResolvedRuleBundle;

function spec(over: Record<string, unknown> = {}) {
  const a = createCodexAdapter({ graceMs: 200 });
  return {
    runId: 'run-1' as RunId,
    workdir: 'D:\\work\\app' as AbsolutePath,
    mode: { kind: 'fresh', instruction: 'fix the bug' },
    rules: a.materializeRules({ ...bundle, rules: [{ kind: 'style', id: 'r1' as RuleId, title: 'Spacing', body: '4px', appliesTo: [] }] } as ResolvedRuleBundle, CODEX_CAPABILITIES),
    auth: { mode: 'api-key' },
    labeoMcp: null,
    model: null,
    secretEnv: [{ envVar: 'OPENAI_API_KEY', secret: KEY }],
    limits: { wallClockMs: 1000, idleMs: 1000 },
    executable: EXE,
    ...over,
  };
}

/** Speaks enough app-server to finish one turn. */
function scripted(done: (text: string) => void): (msg: Record<string, unknown>, p: Fake) => void {
  return (msg, p) => {
    if (msg.method === 'initialize') p.stdoutLines.push({ id: msg.id, result: { userAgent: 'codex' } });
    if (msg.method === 'thread/start' || msg.method === 'thread/resume') {
      p.stdoutLines.push({ id: msg.id, result: { thread: { id: msg.method === 'thread/resume' ? msg.params && (msg.params as { threadId: string }).threadId : 'thr_1' } } });
    }
    if (msg.method === 'turn/start') {
      p.stdoutLines.push({ id: msg.id, result: { turn: { id: 'turn_1', status: 'inProgress' } } });
      p.stdoutLines.push({ method: 'item/agentMessage/delta', params: { itemId: 'm1', delta: 'hello' } });
      done('turn');
      p.stdoutLines.push({ method: 'turn/completed', params: { turn: { id: 'turn_1', status: 'completed' } } });
      p.end(0);
    }
    if (msg.method === 'turn/interrupt') {
      p.stdoutLines.push({ id: msg.id, result: {} });
      p.stdoutLines.push({ method: 'turn/completed', params: { turn: { id: 'turn_1', status: 'interrupted' } } });
      p.end(0);
    }
    if (msg.result && (msg.result as { decision?: string }).decision) done((msg.result as { decision: string }).decision);
  };
}

async function eventsOf(session: { events: AsyncIterable<import('../../core/types/adapter').AgentEvent> }) {
  const out = [];
  for await (const e of session.events) out.push(e);
  return out;
}

describe('codex probe and rules', () => {
  it('probe: missing binary, old version, login status without keeping the output', async () => {
    expect(await probeCodex({ resolveExecutable: async () => null } as unknown as AdapterHost)).toEqual({ status: 'not-installed', installHint: 'agent.install.codex' });
    const old = await probeCodex({
      resolveExecutable: async () => EXE,
      exec: async () => ({ exitCode: 0, stdout: 'codex-cli 0.1.0\n', stderr: '' }),
    } as unknown as AdapterHost);
    expect(old.status).toBe('unsupported-version');
    let quiet = false;
    const ready = await probeCodex({
      resolveExecutable: async () => EXE,
      exec: async (s: { args: string[]; quiet?: boolean }) => {
        if (s.args[0] === '--version') return { exitCode: 0, stdout: 'codex-cli 0.98.0', stderr: '' };
        quiet = s.quiet === true;
        return { exitCode: 0, stdout: 'Logged in using ChatGPT\n', stderr: '' };
      },
    } as unknown as AdapterHost);
    expect(ready).toMatchObject({ status: 'ready', version: '0.98.0', auth: { kind: 'signed-in', method: 'subscription-login' } });
    expect(JSON.stringify(ready)).not.toContain('ChatGPT');
    expect(quiet).toBe(true);
    expect(parseLoginStatus(1, 'nope')).toEqual({ kind: 'signed-out', loginHint: 'codex login' });
    expect(parseLoginStatus(null, '')).toEqual({ kind: 'unknown' });
  });

  it('rules go to developer instructions and never AGENTS.md', () => {
    const b: ResolvedRuleBundle = {
      sources: [], hash: 'h1' as ContentHash,
      rules: [
        { kind: 'style', id: 'r1' as RuleId, title: 'Spacing', body: '4px', appliesTo: [] },
        { kind: 'skill', id: 'r2' as RuleId, name: '../x', description: 'bad', body: '', files: [] },
      ],
      directives: [{ kind: 'explanation-block', formatVersion: 1, depth: 'brief' }],
    };
    const one = materializeCodexRules(b);
    expect(materializeCodexRules(b)).toEqual(one);
    expect(one.files.map((f) => f.path)).toEqual(['.labeo/guides/design.md']);
    expect(one.channelsUsed).toEqual(['system-prompt-append']);
    expect(one.undelivered).toEqual(['r2']);
    expect(String(one.startOptions.developerInstructions)).toContain('Spacing');
    expect(String(one.startOptions.developerInstructions)).toContain('Walk parent directories');
    expect(String(one.startOptions.developerInstructions)).toContain('.labeo/guides/design.md');
    expect(one.files.some((f) => f.path === 'AGENTS.md' || f.path === 'CLAUDE.md')).toBe(false);
  });

  it('model/list keeps Default first and per-model efforts', () => {
    const rows = codexModelOptions([
      { id: 'gpt-x', displayName: 'GPT X', isDefault: true, description: 'everyday', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] },
      { id: 'gpt-hidden', hidden: true, displayName: 'Hidden' },
    ]);
    expect(rows.map((r) => r.id)).toEqual([null, 'gpt-x']);
    expect(rows[0]?.efforts?.map((e) => e.id)).toEqual(['low', 'high']);
    expect(rows[1]?.efforts?.map((e) => e.label)).toEqual(['Low', 'High']);
  });
});

describe('codex app-server session', () => {
  it('one finished, thread id resumed, key only on api-key, approvals pass Allow through', async () => {
    const seen: Record<string, unknown>[] = [];
    const spawns: SpawnSpec[] = [];
    const a = createCodexAdapter({ graceMs: 200 });
    const h = host(spawns, (s) => proc((msg, p) => { seen.push(msg); scripted(() => {})(msg, p); }).bind(s));
    const started = await a.start(spec() as never, h);
    if (!started.ok) throw new Error(JSON.stringify(started.error));
    const ev = await eventsOf(started.value);
    expect(ev.filter((e) => e.kind === 'finished')).toHaveLength(1);
    expect(ev.at(-1)?.kind).toBe('finished');
    expect(ev.find((e) => e.kind === 'session-started')).toMatchObject({ sessionRef: 'thr_1' });
    expect(ev.find((e) => e.kind === 'assistant-text')).toMatchObject({ text: 'hello' });
    expect(spawns[0]?.args).toEqual(['app-server', '--listen', 'stdio://']);
    expect(spawns[0]?.secretEnv.map((s) => s.envVar)).toEqual(['OPENAI_API_KEY']);
    expect(spawns[0]?.env.OPENAI_API_KEY).toBeUndefined();
    const thread = seen.find((m) => m.method === 'thread/start');
    expect(JSON.stringify(thread?.params)).toContain('Spacing');
    expect(CODEX_CAPABILITIES.transport).toBe('app-server-json-rpc');

    const spawns2: SpawnSpec[] = [];
    const h2 = host(spawns2, (s) => proc((msg, p) => scripted(() => {})(msg, p)).bind(s));
    const sub = await a.start(spec({ auth: { mode: 'subscription-login' } }) as never, h2);
    if (!sub.ok) throw new Error(JSON.stringify(sub.error));
    await eventsOf(sub.value);
    expect(spawns2[0]?.secretEnv).toEqual([]);
    expect(spawns2[0]?.env.OPENAI_API_KEY).toBeUndefined();

    const resumed: string[] = [];
    const h3 = host([], (s) => proc((msg, p) => { if (msg.method === 'thread/resume') resumed.push(String((msg.params as { threadId: string }).threadId)); scripted(() => {})(msg, p); }).bind(s));
    const again = await a.start(spec({ mode: { kind: 'resume', sessionRef: 'thr_9' as AgentSessionRef, message: 'continue' } }) as never, h3);
    if (!again.ok) throw new Error(JSON.stringify(again.error));
    await eventsOf(again.value);
    expect(resumed).toEqual(['thr_9']);
  });

  it('decision-needed returns Allow as accept, and unknown lines stay warnings', async () => {
    let decision = '';
    const spawns: SpawnSpec[] = [];
    const a = createCodexAdapter({ graceMs: 200 });
    const h = host(spawns, (s) => proc((msg, p) => {
      if (msg.method === 'initialize') p.stdoutLines.push({ id: msg.id, result: {} });
      if (msg.method === 'thread/start') p.stdoutLines.push({ id: msg.id, result: { thread: { id: 'thr_1' } } });
      if (msg.method === 'turn/start') {
        p.stdoutLines.push({ id: msg.id, result: { turn: { id: 'turn_1', status: 'inProgress' } } });
        p.stdoutLines.pushRaw('not json');
        p.stdoutLines.pushRaw('also not json');
        p.stdoutLines.push({ method: 'item/commandExecution/requestApproval', id: 9, params: { command: 'npm test', threadId: 'thr_1', turnId: 'turn_1' } });
      }
      if (msg.id === 9) {
        decision = String((msg.result as { decision: string }).decision);
        p.stdoutLines.push({ method: 'item/completed', params: { item: { id: 'a', type: 'agentMessage', text: 'allowed' } } });
        p.stdoutLines.push({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
        p.end(0);
      }
    }).bind(s));
    const started = await a.start(spec() as never, h);
    if (!started.ok) throw new Error(JSON.stringify(started.error));
    const ev = [];
    for await (const e of started.value.events) {
      ev.push(e);
      if (e.kind === 'decision-needed') expect((await started.value.answer(e.token, { kind: 'permission', allow: true })).ok).toBe(true);
    }
    expect(decision).toBe('accept');
    expect(ev.filter((e) => e.kind === 'warning').length).toBeGreaterThanOrEqual(2);
    expect(ev.filter((e) => e.kind === 'finished')).toHaveLength(1);
    expect(ev.at(-1)).toMatchObject({ kind: 'finished', report: { finalMessage: 'allowed', outcome: { kind: 'completed' } } });
    expect((await started.value.answer('nope' as never, { kind: 'permission', allow: true })).ok).toBe(false);
  });

  it('cancel uses turn/interrupt', async () => {
    let interrupted = false;
    const a = createCodexAdapter({ graceMs: 200 });
    const h = host([], (s) => proc((msg, p) => {
      if (msg.method === 'initialize') p.stdoutLines.push({ id: msg.id, result: {} });
      if (msg.method === 'thread/start') p.stdoutLines.push({ id: msg.id, result: { thread: { id: 'thr_1' } } });
      if (msg.method === 'turn/start') p.stdoutLines.push({ id: msg.id, result: { turn: { id: 'turn_1', status: 'inProgress' } } });
      if (msg.method === 'turn/interrupt') { interrupted = true; p.stdoutLines.push({ id: msg.id, result: {} }); p.stdoutLines.push({ method: 'turn/completed', params: { turn: { status: 'interrupted' } } }); p.end(0); }
    }).bind(s));
    const started = await a.start(spec() as never, h);
    if (!started.ok) throw new Error(JSON.stringify(started.error));
    const all = eventsOf(started.value);
    await new Promise((r) => setTimeout(r, 30));
    await started.value.cancel();
    const ev = await all;
    expect(interrupted).toBe(true);
    expect(ev.filter((e) => e.kind === 'finished')).toHaveLength(1);
    expect(ev.at(-1)).toMatchObject({ kind: 'finished', report: { outcome: { kind: 'cancelled' } } });
  });

  it('falls back to one-shot exec when app-server exits before initialize', async () => {
    const spawns: SpawnSpec[] = [];
    const a = createCodexAdapter({ graceMs: 200 });
    let n = 0;
    const h = host(spawns, (s) => {
      n += 1;
      if (n === 1) return proc(() => {}).bind(s);
      return proc((msg, p) => { if (String(msg).includes('never')) p.end(0); }).bind(s);
    });
    const first = new Promise<Fake | null>((resolve) => {
      const orig = h.spawn.bind(h);
      h.spawn = (s) => {
        const p = orig(s);
        if (spawns.length === 1) queueMicrotask(() => (p as Fake).end(1));
        else resolve(p as Fake);
        return p;
      };
    });
    const started = a.start(spec() as never, h);
    const exec = await first;
    exec?.stdoutLines.push({ type: 'thread.started', thread_id: 'thr_exec' });
    exec?.stdoutLines.push({ type: 'turn.completed' });
    exec?.end(0);
    const r = await started;
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    const ev = await eventsOf(r.value);
    expect(spawns[1]?.args.slice(0, 2)).toEqual(['exec', '--json']);
    expect(ev.filter((e) => e.kind === 'finished')).toHaveLength(1);
    expect(ev.find((e) => e.kind === 'session-started')).toMatchObject({ sessionRef: 'thr_exec' });
  });
});
