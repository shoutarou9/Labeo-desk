import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdapterHost, AgentEvent, AgentSession, SpawnSpec } from '../../core/types/adapter';
import type { AbsolutePath, ContentHash, IsoTimestamp, RunId, SecretRef } from '../../core/types/primitives';
import type { ResolvedRuleBundle } from '../../core/types/rules';
import { createGrokAdapter } from './grok-adapter';
import { GROK_CAPABILITIES } from './capabilities';
import { grokSystemOf, materializeGrokRules } from './rules';
import { applySseData, consumeSse, emptyAcc, takeSseEvents } from './sse';
import { resolveWorkspacePath, runGrokTool } from './tools';

const KEY = 'xai-test-key';
const SECRET = 'ss:xai' as SecretRef;
const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function sseResponse(chunks: string[], status = 200): Response {
  const enc = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(c) { for (const chunk of chunks) c.enqueue(enc.encode(chunk)); c.close(); },
  }), { status, headers: { 'content-type': 'text/event-stream' } });
}

function data(obj: unknown): string {
  return `data: ${JSON.stringify(obj)}\n\n`;
}

async function drain(session: AgentSession): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of session.events) out.push(e);
  return out;
}

function finished(events: AgentEvent[]) {
  return events.filter((e) => e.kind === 'finished');
}

describe('Grok SSE', () => {
  it('joins tool-call arguments split across chunks and reads usage', () => {
    const raw = [
      data({ choices: [{ delta: { content: 'Hi' } }] }),
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_file', arguments: '' } }] } }] })}\n`,
      `\ndata: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"path":"a.ts"}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 4, completion_tokens: 2 } })}\n\n`,
      'data: [DONE]\n\n',
    ].join('');
    const acc = emptyAcc();
    let buf = '';
    let text = '';
    const mid = raw.indexOf('read_file') + 2;
    for (const part of [raw.slice(0, mid), raw.slice(mid)]) {
      buf += part;
      const taken = takeSseEvents(buf);
      buf = taken.rest;
      for (const ev of taken.events) text += applySseData(acc, ev);
    }
    expect(buf).toBe('');
    expect(text).toBe('Hi');
    expect(acc.tools).toEqual([{ id: 'c1', name: 'read_file', arguments: '{"path":"a.ts"}' }]);
    expect(acc.finish).toBe('tool_calls');
    expect(acc.usage).toEqual({ inputTokens: 4, outputTokens: 2 });
  });

  it('stops a stream when the signal aborts', async () => {
    const stream = new ReadableStream<Uint8Array>({ start() {} });
    const ac = new AbortController();
    const pending = consumeSse(stream, ac.signal, () => {});
    ac.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('Grok workspace tools', () => {
  it('refuses paths outside the workspace, including a junction', async () => {
    const parent = tmp('labeo-grok-');
    const root = path.join(parent, 'root');
    const outside = path.join(parent, 'outside');
    fs.mkdirSync(root);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'safe');
    fs.writeFileSync(path.join(root, 'in.txt'), 'inside');
    expect(resolveWorkspacePath(root, 'in.txt')?.rel).toBe('in.txt');
    expect(resolveWorkspacePath(root, '../outside/secret.txt')).toBeNull();
    expect(resolveWorkspacePath(root, path.join(outside, 'secret.txt'))).toBeNull();
    const host = fakeHost();
    const read = await runGrokTool('read_file', { path: '../outside/secret.txt' }, { root, host, signal: new AbortController().signal });
    expect(read.text).toMatch(/outside the workspace/);
    expect(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8')).toBe('safe');
    const wrote = await runGrokTool('write_file', { path: 'note.txt', content: 'ok' }, { root, host, signal: new AbortController().signal });
    expect(wrote).toEqual({ text: 'wrote note.txt', written: 'note.txt' });
    expect(fs.readFileSync(path.join(root, 'note.txt'), 'utf8')).toBe('ok');
    fs.symlinkSync(outside, path.join(root, 'link'), 'junction');
    expect(resolveWorkspacePath(root, 'link/secret.txt')).toBeNull();
    const via = await runGrokTool('read_file', { path: 'link/secret.txt' }, { root, host, signal: new AbortController().signal });
    expect(via.text).toMatch(/outside the workspace/);
    expect(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8')).toBe('safe');
  });
});

describe('Grok adapter', () => {
  it('probes ready and offers only a pasted API key', async () => {
    const a = createGrokAdapter();
    expect(a.id).toBe('grok-api');
    expect(a.displayName).toBe('Grok');
    expect(a.mark).toBe('grok');
    expect(a.signIn).toBeNull();
    expect(a.authModes).toEqual([{ mode: 'api-key', legalStatus: 'cleared', envVar: 'XAI_API_KEY', conflictingEnvVars: [], signIn: null }]);
    const p = await a.probe(fakeHost());
    expect(p.status).toBe('ready');
    if (p.status === 'ready') expect(p.capabilities).toBe(GROK_CAPABILITIES);
  });

  it('puts built-in defaults and the UI design guide in the system prompt and writes no files', () => {
    const bundle = { sources: [], rules: [], directives: [], hash: 'h' as ContentHash } as unknown as ResolvedRuleBundle;
    const one = materializeGrokRules(bundle);
    expect(materializeGrokRules(bundle)).toEqual(one);
    expect(one.files).toEqual([]);
    const system = grokSystemOf(one);
    expect(system).toContain('Walk parent directories');
    expect(system).toContain('follow the UI design guide section in this prompt');
    expect(system).toContain('hover, focus-visible, and disabled');
    expect(system).not.toContain('.labeo/guides/design.md');
  });

  it('streams text, runs a tool, then continues with the tool result', async () => {
    const root = tmp('labeo-grok-run-');
    fs.writeFileSync(path.join(root, 'note.txt'), 'hello-note');
    const bodies: { model?: string; stream?: boolean; stream_options?: { include_usage?: boolean }; messages?: { role?: string; content?: string }[] }[] = [];
    const headers: string[] = [];
    const execs: (SpawnSpec & { timeoutMs: number; quiet?: boolean })[] = [];
    const logs: string[] = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const h = init?.headers as Record<string, string>;
      headers.push(h.Authorization ?? '');
      const body = JSON.parse(String(init?.body)) as (typeof bodies)[number];
      bodies.push(body);
      if (bodies.length === 1) {
        return sseResponse([
          data({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_file', arguments: '{"path":"note.txt"}' } }] }, finish_reason: 'tool_calls' }] }),
          'data: [DONE]\n\n',
        ]);
      }
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"got it"}}]}\n',
        '\n',
        data({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } }),
        'data: [DONE]\n\n',
      ]);
    };
    const a = createGrokAdapter({ fetchImpl });
    const host = fakeHost({
      exec: async (spec) => { execs.push(spec); return { exitCode: 0, stdout: `${KEY}\n`, stderr: '' }; },
      log: (_s, line) => logs.push(line),
    });
    const started = await a.start(specOf(a, root, { model: 'grok-4' }), host);
    if (!started.ok) throw new Error('start failed');
    const ev = await drain(started.value);
    expect(headers).toEqual([`Bearer ${KEY}`, `Bearer ${KEY}`]);
    expect(bodies[0]).toMatchObject({ model: 'grok-4', stream: true, stream_options: { include_usage: true } });
    expect(bodies[1]?.messages?.some((m) => m.role === 'tool' && m.content?.includes('hello-note'))).toBe(true);
    expect(ev.some((e) => e.kind === 'activity' && e.label.startsWith('Reading'))).toBe(true);
    expect(ev.filter((e) => e.kind === 'assistant-text').map((e) => e.kind === 'assistant-text' ? e.text : '').join('')).toBe('got it');
    expect(finished(ev)).toHaveLength(1);
    expect(finished(ev)[0]).toMatchObject({ report: { outcome: { kind: 'completed' }, finalMessage: 'got it', usage: { inputTokens: 3, outputTokens: 2, costUsd: null } } });
    expect(execs[0]?.secretEnv).toEqual([{ envVar: 'XAI_API_KEY', secret: SECRET }]);
    expect(execs[0]?.quiet).toBe(true);
    expect(logs.join('\n')).not.toContain(KEY);
    expect(JSON.stringify(bodies)).not.toContain(KEY);

    const again = await a.start(specOf(a, root, { mode: { kind: 'resume', sessionRef: finished(ev)[0]!.report.sessionRef!, message: 'more' }, model: null }), host);
    if (!again.ok) throw new Error('resume failed');
    const ev2 = await drain(again.value);
    const resumed = bodies.at(-1)?.messages ?? [];
    expect(resumed.some((m) => m.role === 'assistant' && m.content === 'got it')).toBe(true);
    expect(resumed.some((m) => m.role === 'user' && m.content === 'more')).toBe(true);
    expect(bodies.at(-1)?.model).toBe('grok-code-fast-1');
    expect(finished(ev2)[0]?.report.outcome).toEqual({ kind: 'completed' });
  });

  it('does not write a file outside the workspace when the model asks', async () => {
    const parent = tmp('labeo-grok-escape-');
    const root = path.join(parent, 'root');
    const outside = path.join(parent, 'outside');
    fs.mkdirSync(root);
    fs.mkdirSync(outside);
    const secret = path.join(outside, 'secret.txt');
    fs.writeFileSync(secret, 'safe');
    const bodies: { messages?: { role?: string; content?: string | null }[] }[] = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as (typeof bodies)[number];
      bodies.push(body);
      if (bodies.length === 1) {
        return sseResponse([
          data({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'write_file', arguments: JSON.stringify({ path: secret, content: 'pwned' }) } }] }, finish_reason: 'tool_calls' }] }),
          'data: [DONE]\n\n',
        ]);
      }
      return sseResponse([data({ choices: [{ delta: { content: 'no' }, finish_reason: 'stop' }] }), 'data: [DONE]\n\n']);
    };
    const a = createGrokAdapter({ fetchImpl });
    const started = await a.start(specOf(a, root), fakeHost());
    if (!started.ok) throw new Error('start failed');
    await drain(started.value);
    expect(fs.readFileSync(secret, 'utf8')).toBe('safe');
    expect(bodies[1]?.messages?.some((m) => m.role === 'tool' && String(m.content).includes('outside the workspace'))).toBe(true);
  });

  it('aborts the HTTP request and a running command', async () => {
    const root = tmp('labeo-grok-cancel-');
    const acSignals: AbortSignal[] = [];
    const hanging: typeof fetch = (_url, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) throw new Error('missing signal');
      acSignals.push(signal);
      signal.addEventListener('abort', () => {
        const e = new Error('aborted');
        e.name = 'AbortError';
        reject(e);
      });
    });
    const a = createGrokAdapter({ fetchImpl: hanging });
    const started = await a.start(specOf(a, root), fakeHost());
    if (!started.ok) throw new Error('start failed');
    const evP = drain(started.value);
    await waitFor(() => acSignals.length > 0);
    await started.value.cancel();
    const ev = await evP;
    expect(acSignals[0]!.aborted).toBe(true);
    expect(finished(ev).map((e) => e.report.outcome)).toEqual([{ kind: 'cancelled' }]);

    let killed = false;
    const spawns: SpawnSpec[] = [];
    const commandFetch: typeof fetch = async () => sseResponse([
      data({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'run_command', arguments: '{"command":"ping -n 30 127.0.0.1"}' } }] }, finish_reason: 'tool_calls' }] }),
      'data: [DONE]\n\n',
    ]);
    const b = createGrokAdapter({ fetchImpl: commandFetch });
    const host = fakeHost({
      spawn: (spec) => {
        spawns.push(spec);
        let release!: () => void;
        const gate = new Promise<void>((r) => { release = r; });
        let resolveExit!: (v: { exitCode: number | null }) => void;
        const exited = new Promise<{ exitCode: number | null }>((r) => { resolveExit = r; });
        const end = () => { release(); resolveExit({ exitCode: null }); };
        return {
          pid: 7,
          stdoutLines: (async function* () { await gate; })(),
          stderrLines: (async function* () {})(),
          write: async () => {},
          closeStdin() {},
          kill: async () => { killed = true; end(); },
          exited,
        };
      },
    });
    const run = await b.start(specOf(b, root), host);
    if (!run.ok) throw new Error('start failed');
    const ev2P = drain(run.value);
    await waitFor(() => spawns.length > 0);
    await run.value.cancel();
    const ev2 = await ev2P;
    expect(killed).toBe(true);
    expect(spawns[0]?.secretEnv).toEqual([]);
    expect(spawns[0]?.cwd).toBe(root);
    expect(finished(ev2).map((e) => e.report.outcome)).toEqual([{ kind: 'cancelled' }]);
  });
});

function specOf(a: ReturnType<typeof createGrokAdapter>, root: string, over: Record<string, unknown> = {}) {
  const bundle = { sources: [], rules: [], directives: [], hash: 'h' as ContentHash } as unknown as ResolvedRuleBundle;
  return {
    runId: 'run-1' as RunId,
    workdir: root as AbsolutePath,
    mode: { kind: 'fresh' as const, instruction: 'look' },
    rules: a.materializeRules(bundle, GROK_CAPABILITIES),
    auth: { mode: 'api-key' as const },
    labeoMcp: null,
    model: null,
    secretEnv: [{ envVar: 'XAI_API_KEY', secret: SECRET }],
    limits: { wallClockMs: 1000, idleMs: 1000 },
    ...over,
  };
}

function fakeHost(over: Partial<AdapterHost> = {}): AdapterHost {
  return {
    resolveExecutable: async () => null,
    spawn: () => { throw new Error('unexpected spawn'); },
    exec: async () => ({ exitCode: 0, stdout: `${KEY}\n`, stderr: '' }),
    openConsole: async () => false,
    log: () => {},
    spawnNodeWorker: () => { throw new Error('unexpected worker'); },
    now: () => '2026-12-17T00:00:00.000Z' as IsoTimestamp,
    ...over,
  };
}

async function waitFor(pred: () => boolean): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timed out');
}
