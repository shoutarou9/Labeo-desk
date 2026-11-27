// M2: labeo-supervisor.exe + RunHost on real processes (docs/12 M2 "Supervisor tests").
import { afterAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { createFakeAdapter } from '../../adapters/fake/fake-adapter';
import { runSpec, SECRET_REF, SECRET_VALUE } from '../../adapters/contract-tests/suite';
import { guardSession } from '../../core/lifecycle/session-guard';
import type { AgentEvent } from '../../core/types/adapter';
import type { AbsolutePath } from '../../core/types/primitives';
import { openRunPipe } from '../mcp/run-pipe';
import { resolveExecutable } from './resolve';
import { sanitizedEnv } from './env';
import { FAKE_AGENT, SUPERVISOR, TSX_LOADER, cleanupTemp, tempDir, makeHost, marker, processesWith, treeCommandLines, waitFor } from './test-host.test-util';

afterAll(() => cleanupTemp());
const workdir = () => { const d = tempDir('labeo wt ラベオ '); fs.writeFileSync(path.join(d, 'README.md'), '# x\n'); return d; };
const stats = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as { exitCode: number; totalProcesses: number; activeAtChildExit: number };

async function runFake(instruction: string, opts: { profile?: 'live' | 'no-live'; secrets?: Record<string, string>; onEvent?: (e: AgentEvent, s: ReturnType<typeof guardSession>) => Promise<void> | void } = {}) {
  const { host, transcript } = makeHost({ secrets: opts.secrets ?? { [SECRET_REF]: SECRET_VALUE } });
  const adapter = createFakeAdapter({ profile: opts.profile ?? 'live', graceMs: 1500 });
  const wd = workdir();
  const r = await adapter.start({ ...runSpec(adapter, { instruction }), workdir: wd as AbsolutePath }, host);
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  const exited = host.allExited().then(() => host.processes[0]?.exited ?? Promise.resolve({ exitCode: null })).then((p) => p);
  const s = guardSession(r.value, exited, () => host.now());
  const events: AgentEvent[] = [];
  for await (const e of s.events) { events.push(e); await opts.onEvent?.(e, s); }
  await host.allExited();
  return { host, transcript, events, wd, session: s };
}
const finished = (ev: AgentEvent[]) => ev.filter((e): e is Extract<AgentEvent, { kind: 'finished' }> => e.kind === 'finished');

describe('labeo-supervisor.exe', () => {
  it('runs an agent from paths with spaces and non-ASCII characters (exe and worktree)', async () => {
    const dir = tempDir('labeo sup ラベオ ');
    const exe = path.join(dir, 'labeo-supervisor.exe');
    fs.copyFileSync(SUPERVISOR, exe);
    const { host } = makeHost({ supervisor: exe });
    const adapter = createFakeAdapter({ profile: 'live' });
    const wd = workdir();
    const r = await adapter.start({ ...runSpec(adapter, { instruction: 'scenario:write-files' }), workdir: wd as AbsolutePath, secretEnv: [] }, host);
    if (!r.ok) throw new Error('start failed');
    const ev: AgentEvent[] = [];
    for await (const e of guardSession(r.value, host.processes[0]!.exited, () => host.now()).events) ev.push(e);
    expect(finished(ev)[0]?.report.outcome).toEqual({ kind: 'completed' });
    expect(fs.readFileSync(path.join(wd, 'src', 'feature.ts'), 'utf8')).toContain('feature');
  });

  it('contains 100+ processes in one Job Object and counts them', async () => {
    const { host, events } = await runFake('scenario:many-processes');
    expect(finished(events)[0]?.report.finalMessage).toBe('spawned 120');
    const s = stats(host.processes[0]!.statsFile);
    expect(s.totalProcesses).toBeGreaterThanOrEqual(121);
  });

  it('kills background grandchildren (detached and `start /b`) when the agent exits', async () => {
    const m = marker('bg');
    const { host, events } = await runFake(`scenario:background-grandchild marker=${m}`);
    expect(finished(events)[0]?.report.outcome).toEqual({ kind: 'completed' });
    const s = stats(host.processes[0]!.statsFile);
    expect(s.activeAtChildExit).toBeGreaterThanOrEqual(3); // they were alive when the agent exited
    expect(await waitFor(() => processesWith(m).length === 0)).toBe(true);
  });

  it('kill-on-close: killing the supervisor kills the whole tree', async () => {
    const m = marker('kc');
    const { host } = makeHost();
    const adapter = createFakeAdapter({ profile: 'live' });
    const r = await adapter.start({ ...runSpec(adapter, { instruction: `scenario:hang-with-tree marker=${m}` }), workdir: workdir() as AbsolutePath, secretEnv: [] }, host);
    if (!r.ok) throw new Error('start failed');
    const it2 = r.value.events[Symbol.asyncIterator]();
    for (;;) { const n = await it2.next(); if (n.done || (n.value.kind === 'assistant-text' && n.value.text === 'ready')) break; }
    expect(await waitFor(() => processesWith(m).length >= 2)).toBe(true);
    await host.killAll();
    expect(await waitFor(() => processesWith(m).length === 0)).toBe(true);
  });

  it('dies with its parent: killing the Labeo process leaves no agent process behind', async () => {
    const m = marker('pd');
    // The scenario writes files: give the agent a temp folder (without --workdir it wrote into this repo's src/).
    const dir = workdir();
    // A stand-in for Labeo main: starts the supervisor with --parent <its own pid>, then gets TerminateProcess'd.
    const parent = spawn(process.execPath, ['-e', `
      const { spawn } = require('node:child_process');
      spawn(${JSON.stringify(SUPERVISOR)}, ['run', '--parent', String(process.pid), '--', process.execPath, '--import', ${JSON.stringify(TSX_LOADER)}, ${JSON.stringify(FAKE_AGENT)}, '--workdir', ${JSON.stringify(dir)}, '--instruction', 'scenario:hang-with-tree marker=${m}'], { stdio: ['pipe', 'inherit', 'inherit'] });
      setInterval(() => {}, 1000);`], { stdio: ['ignore', 'pipe', 'inherit'], cwd: process.cwd() });
    await new Promise<void>((resolve) => parent.stdout.on('data', (d: Buffer) => { if (d.toString().includes('"ready"')) resolve(); }));
    expect(processesWith(m).length).toBeGreaterThanOrEqual(2);
    parent.kill();
    expect(await waitFor(() => processesWith(m).length === 0)).toBe(true);
  });

  it('refuses batch files (no shell, ever)', () => {
    const { host } = makeHost();
    expect(() => host.spawn({ executable: 'C:\\x\\agent.cmd' as AbsolutePath, args: [], cwd: os.tmpdir() as AbsolutePath, env: {}, secretEnv: [], io: 'pipes' })).toThrow(/batch files/);
  });
});

describe('RunHost: host side of contract tests 2, 3 and 7 on real processes', () => {
  it('2. process exit without finished → crashed with the real exit code', async () => {
    const { events } = await runFake('scenario:crash');
    expect(finished(events)).toHaveLength(1);
    expect(finished(events)[0]?.report.outcome).toEqual({ kind: 'crashed', exitCode: 3 });
  });

  it('a non-zero exit after finished is not a crash (Cursor SDK worker)', async () => {
    const { events, host } = await runFake('scenario:exit-9-after-result');
    expect(finished(events)[0]?.report.outcome).toEqual({ kind: 'completed' });
    expect((await host.processes[0]!.exited).exitCode).toBe(9);
  });

  it('3. cancel is idempotent and ends with finished(cancelled), also when the agent ignores the interrupt; the tree is gone', async () => {
    for (const s of ['hang-with-tree', 'hang-ignore-interrupt']) {
      const m = marker('cx');
      const t0 = Date.now();
      let cancelled = false;
      const { events } = await runFake(`scenario:${s} marker=${m}`, {
        onEvent: async (e, sess) => { if (!cancelled && e.kind === 'session-started') { cancelled = true; await new Promise((r) => setTimeout(r, 300)); await Promise.all([sess.cancel(), sess.cancel()]); } },
      });
      expect(finished(events), s).toHaveLength(1);
      expect(finished(events)[0]?.report.outcome, s).toEqual({ kind: 'cancelled' });
      expect(Date.now() - t0, s).toBeLessThan(10_000);
      expect(await waitFor(() => processesWith(m).length === 0), s).toBe(true);
    }
  });

  it('7. secrets reach only the env: never argv (whole process tree), never the transcript', async () => {
    const m = marker('sx');
    let seen: string[] = [];
    const { transcript, events } = await runFake(`scenario:hang-with-tree marker=${m}`, {
      onEvent: async (e, sess) => {
        if (e.kind === 'assistant-text' && e.text === 'ready') {
          seen = processesWith(m).map((p) => p.cmd).concat(treeCommandLines(process.pid));
          await sess.cancel();
        }
      },
    });
    expect(finished(events)).toHaveLength(1);
    expect(seen.length).toBeGreaterThan(2);
    for (const cmd of seen) expect(cmd).not.toContain(SECRET_VALUE);
    expect(JSON.stringify(transcript)).not.toContain(SECRET_VALUE);
  });

  it('the child env is sanitized plus the run secret: no editor or Labeo variables leak', async () => {
    process.env.LABEO_TEST_LEAK = 'should-not-leak';
    const { events } = await runFake('scenario:env-names');
    delete process.env.LABEO_TEST_LEAK;
    const names = JSON.parse((events.find((e) => e.kind === 'assistant-text') as { text: string }).text) as string[];
    expect(names).toContain('FAKE_API_KEY');
    expect(names).not.toContain('LABEO_TEST_LEAK');
    expect(names).not.toContain('ELECTRON_RUN_AS_NODE');
    expect(names.some((n) => /^VSCODE_|^CLAUDE/.test(n))).toBe(false);
  });
});

describe('executable resolution and env', () => {
  it('resolves npm .cmd shims to the wrapped exe or JS entry, never to the shim', () => {
    const dir = tempDir('labeo path ラベオ ');
    fs.mkdirSync(path.join(dir, 'node_modules', 'tool', 'bin'), { recursive: true });
    fs.copyFileSync(SUPERVISOR, path.join(dir, 'node_modules', 'tool', 'bin', 'tool.exe'));
    fs.writeFileSync(path.join(dir, 'node_modules', 'tool', 'cli.js'), '');
    fs.writeFileSync(path.join(dir, 'native.cmd'), '@ECHO off\r\n"%dp0%\\node_modules\\tool\\bin\\tool.exe"   %*\r\n');
    fs.writeFileSync(path.join(dir, 'script.cmd'), '@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\tool\\cli.js" %*\r\n');
    const env = { PATH: dir };
    expect(resolveExecutable(['native'], env)?.endsWith('tool.exe')).toBe(true);
    expect(resolveExecutable(['script'], env)?.endsWith('cli.js')).toBe(true);
    expect(resolveExecutable(['missing'], env)).toBe(null);
  });
  it('sanitizedEnv keeps the allowlist only, case-insensitively and once', () => {
    const env = sanitizedEnv({ Path: 'C:\\x', SYSTEMROOT: 'C:\\Windows', ANTHROPIC_API_KEY: 'k', ELECTRON_RUN_AS_NODE: '1', TEMP: 'C:\\t' });
    expect(env).toEqual({ Path: 'C:\\x', SYSTEMROOT: 'C:\\Windows', TEMP: 'C:\\t' });
  });
});

describe('mcp-relay and the run pipe', () => {
  const relay = (env: Record<string, string>) => spawn(SUPERVISOR, ['mcp-relay'], { env: { ...sanitizedEnv(process.env), ...env }, stdio: ['pipe', 'pipe', 'pipe'] });

  it('relays both ways after a valid token; the token is never in the relay argv', async () => {
    const got: string[] = [];
    const pipe = await openRunPipe({ runId: 'r1' as never, onSession: (s) => { s.on('data', (d: Buffer) => { got.push(d.toString()); s.write('pong\n'); }); } });
    const r = relay(pipe.env);
    const reply = new Promise<string>((resolve) => r.stdout.once('data', (d: Buffer) => resolve(d.toString())));
    r.stdin.write('ping\n');
    expect(await reply).toBe('pong\n');
    expect(got.join('')).toBe('ping\n');
    expect(pipe.stats).toEqual({ accepted: 1, rejected: 0, closedEarly: 0 });
    expect(treeCommandLines(process.pid).join('\n')).not.toContain(pipe.token);
    r.kill();
    await pipe.close();
  });

  it('keeps relaying both ways: many round trips, and server messages while the agent is idle (M3 regression)', async () => {
    let session: import('node:stream').Duplex | null = null;
    const pipe = await openRunPipe({ runId: 'r1b' as never, onSession: (s) => { session = s; s.on('data', (d: Buffer) => { for (const l of d.toString().split('\n').filter(Boolean)) s.write(`echo ${l}\n`); }); } });
    const r = relay(pipe.env);
    const lines: string[] = [];
    r.stdout.on('data', (d: Buffer) => lines.push(...d.toString().split('\n').filter(Boolean)));
    for (let i = 1; i <= 5; i++) {
      r.stdin.write(`m${i}\n`);
      expect(await waitFor(() => lines.includes(`echo m${i}`), 3000), `round trip ${i}`).toBe(true);
    }
    // The relay is blocked reading stdin (agent idle) while the server talks: that must still arrive.
    (session as import('node:stream').Duplex | null)?.write('notice\n');
    expect(await waitFor(() => lines.includes('notice'), 3000)).toBe(true);
    r.stdin.write('m6\n');
    expect(await waitFor(() => lines.includes('echo m6'), 3000)).toBe(true);
    r.kill();
    await pipe.close();
  });

  it('refuses a wrong token, a malformed handshake and a silent client', async () => {
    let sessions = 0;
    const pipe = await openRunPipe({ runId: 'r2' as never, onSession: () => { sessions++; }, handshakeTimeoutMs: 500 });
    const r = relay({ ...pipe.env, LABEO_MCP_TOKEN: 'f'.repeat(48) });
    await new Promise((res) => r.once('exit', res));
    for (const first of ['not json\n', '{"labeoRelay":1}\n', '']) {
      const c = net.connect(pipe.pipeName);
      if (first) c.write(first);
      await new Promise((res) => { c.once('close', res); c.on('error', () => {}); });
    }
    expect(sessions).toBe(0);
    expect(pipe.stats.rejected).toBe(4);
    await pipe.close();
  });

  it('close() ends open sessions (token revoked at the end of the run)', async () => {
    const pipe = await openRunPipe({ runId: 'r3' as never, onSession: () => {} });
    const r = relay(pipe.env);
    await waitFor(() => pipe.stats.accepted === 1);
    const ended = new Promise((res) => r.once('exit', res));
    await pipe.close();
    await ended;
    const late = relay(pipe.env);
    const code = await new Promise<number | null>((res) => late.once('exit', res));
    expect(code).not.toBe(0);
  });
});
