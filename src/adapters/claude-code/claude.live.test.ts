// M3 against the real Claude Code CLI (docs/12 M3). Opt-in: LABEO_LIVE_CLAUDE=1. Uses ANTHROPIC_API_KEY only if it is
// already set, otherwise the user's existing `claude` login (subscription mode, opt-in build flag). Model `haiku`,
// one short session per test. Never prints a key, a token or account details.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AgentEvent, AgentSession, RunSpec } from '../../core/types/adapter';
import type { AbsolutePath, ContentHash, RunId, SecretRef } from '../../core/types/primitives';
import { guardSession } from '../../core/lifecycle/session-guard';
import { cleanupTemp, marker, processesWith, SUPERVISOR, tempDir, waitFor } from '../../infra/process/test-host.test-util';
import { openFakeLabeoMcp } from '../../infra/mcp/fake-gateway.test-util';
import { ClaudeTestHost } from './harness.test-util';
import { createClaudeCodeAdapter } from './claude-adapter';
import { CLAUDE_LOCAL_TOOLS } from './capabilities';
import { SHELL_TOOLS } from './paths';

const LIVE = process.env.LABEO_LIVE_CLAUDE === '1';
const KEY = process.env.ANTHROPIC_API_KEY; // used only if already set; never printed
const KEY_REF = 'ss:anthropic' as SecretRef;
const INVALID_KEY = 'sk-ant-api03-labeo-m3-deliberately-invalid-key-00000000000000000000';
afterAll(cleanupTemp);

const adapter = (over: { minVersion?: string } = {}) => createClaudeCodeAdapter({ graceMs: 4000, ...over });
const work = () => { const d = fs.realpathSync.native(tempDir('labeo live ラベオ ')); execFileSync('git', ['init', '-q'], { cwd: d }); return d; };

function spec(workdir: string, instruction: string, over: Partial<RunSpec> = {}): RunSpec {
  const a = adapter();
  return {
    runId: `live-${Date.now()}` as RunId, workdir: workdir as AbsolutePath, mode: { kind: 'fresh', instruction },
    rules: a.materializeRules({ sources: [], rules: [], directives: [], hash: 'live' as ContentHash }, undefined as never),
    auth: { mode: KEY ? 'api-key' : 'subscription-login' }, labeoMcp: null, model: 'haiku',
    secretEnv: KEY ? [{ envVar: 'ANTHROPIC_API_KEY', secret: KEY_REF }] : [], limits: { wallClockMs: 300_000, idleMs: 120_000 },
    ...over,
  };
}
async function start(s: RunSpec, h: ClaudeTestHost) {
  const r = await adapter().start(s, h);
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return guardSession(r.value, h.lastExited, () => h.now());
}
async function drain(session: AgentSession, onDecision: (e: Extract<AgentEvent, { kind: 'decision-needed' }>) => Promise<void> = async () => {}) {
  const ev: AgentEvent[] = [];
  for await (const e of session.events) { ev.push(e); if (e.kind === 'decision-needed') await onDecision(e); }
  return ev;
}
const finished = (ev: AgentEvent[]) => ev.filter((e): e is Extract<AgentEvent, { kind: 'finished' }> => e.kind === 'finished');
const stdoutJson = (h: ClaudeTestHost) => h.logs.filter((l) => l.stream === 'stdout').map((l) => { try { return JSON.parse(l.line) as Record<string, unknown>; } catch { return null; } }).filter((x): x is Record<string, unknown> => x !== null);
const hostFor = (extra: { redact?: string[] } = {}) => new ClaudeTestHost({ ...(KEY ? { secrets: { [KEY_REF]: KEY } } : {}), ...extra });

describe.runIf(LIVE)('claude-code adapter, real CLI', () => {
  it('D1. probe: installed version is supported; an older-than-supported CLI is unsupported-version (zero tokens)', async () => {
    const ok = await adapter().probe(hostFor());
    expect(ok).toMatchObject({ status: 'ready', version: expect.stringMatching(/^\d+\.\d+\.\d+$/) });
    if (ok.status === 'ready' && !KEY) expect(ok.auth).toEqual({ kind: 'signed-in', method: 'subscription-login' });
    const old = await adapter({ minVersion: '99.0.0' }).probe(hostFor());
    expect(old).toMatchObject({ status: 'unsupported-version', supportedRange: '>=99.0.0' });
  });

  it('11 + D3 + 10 + 4 + 7. only Labeo MCP attached; labeo_* never asks; "allow for this task" covers the repeat; one finished; no token in argv or logs', async () => {
    const gw = await openFakeLabeoMcp('live-mcp', SUPERVISOR);
    const h = hostFor({ redact: [gw.token] });
    const session = await start(spec(work(), [
      'Do these steps in order. Keep replies very short.',
      '1. Call the mcp__labeo__labeo_report_progress tool with message "starting".',
      '2. Run this exact command with your shell tool: node -e "console.log(11)"',
      '3. Run the exact same command again: node -e "console.log(11)"',
      'Then reply with the single word: done',
    ].join('\n'), { labeoMcp: gw.endpoint }), h);
    expect(await session.answer('claude:none' as never, { kind: 'permission', allow: true, remember: 'once' })).toEqual({ ok: false, error: { kind: 'unknown-token', token: 'claude:none' } });
    const decisions: string[] = [];
    const ev = await drain(session, async (e) => {
      // The prompt is { tool, detail }: a shell tool's detail is the command line.
      decisions.push(e.prompt.kind === 'permission' ? `${SHELL_TOOLS.has(e.prompt.tool) ? 'run-command' : e.prompt.tool}:${SHELL_TOOLS.has(e.prompt.tool) ? e.prompt.detail : ''}` : e.prompt.kind);
      expect((await session.answer(e.token, { kind: 'permission', allow: true, remember: 'task' })).ok).toBe(true);
      expect((await session.answer(e.token, { kind: 'permission', allow: true, remember: 'task' })).ok).toBe(false);
    });
    await h.killAll();
    await gw.close();
    expect(finished(ev)).toHaveLength(1);
    expect(ev.at(-1)?.kind).toBe('finished');
    expect(finished(ev)[0]?.report.outcome).toEqual({ kind: 'completed' });
    expect(gw.calls.map((c) => c.tool)).toContain('labeo_report_progress');
    expect(decisions).toEqual(['run-command:node -e "console.log(11)"']); // the labeo tool never asked; the repeat was covered
    const init = stdoutJson(h).find((m) => m.type === 'system' && m.subtype === 'init') as { mcp_servers: { name: string }[] } | undefined;
    expect(init?.mcp_servers.map((s) => s.name)).toEqual(['labeo']); // D3: no account connectors, no user MCP servers
    const tools = (init as { tools?: string[] } | undefined)?.tools ?? [];
    expect(tools).toContain('Write');
    expect(tools.filter((t) => !CLAUDE_LOCAL_TOOLS.includes(t) && !t.startsWith('mcp__labeo__'))).toEqual([]); // M3-2
    const argv = h.spawns.flatMap((s) => s.argv).join(' ');
    expect(argv).not.toContain(gw.token);
    const logs = h.logs.map((l) => l.line).join('\n');
    expect(logs).not.toContain(gw.token);
    expect(logs).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/); // no account email in the transcript
    if (KEY) expect(logs).not.toContain(KEY);
  });

  it('D2. a background command the agent starts dies when the run ends, and no second turn starts', async () => {
    const m = marker('bg');
    const h = hostFor();
    const session = await start(spec(work(), [
      `Start this command in the background with your shell tool (run_in_background) and do not wait for it: node -e "setTimeout(()=>{},120000)" ${m}`,
      'Then reply with the single word: started',
    ].join('\n')), h);
    const ev = await drain(session, async (e) => { await session.answer(e.token, { kind: 'permission', allow: true, remember: 'once' }); });
    expect(finished(ev)).toHaveLength(1);
    expect(finished(ev)[0]?.report.outcome).toEqual({ kind: 'completed' });
    expect(await waitFor(() => processesWith(m).length === 0, 10_000)).toBe(true); // killed with the Job Object
    await h.allExited();
    await new Promise((r) => setTimeout(r, 3000));
    expect(stdoutJson(h).filter((x) => x.type === 'result')).toHaveLength(1); // the CLI never got to start a second turn
    expect(stdoutJson(h).filter((x) => x.type === 'system' && x.subtype === 'init')).toHaveLength(1);
  });

  it('3. cancel during a running command: finished(cancelled) within the grace period; the command is gone', async () => {
    const m = marker('cancel');
    const h = hostFor();
    const session = await start(spec(work(), `Run this command with your shell tool and wait for it to finish: node -e "setTimeout(()=>{},60000)" ${m}`), h);
    let t0 = 0;
    const ev = await drain(session, async (e) => {
      await session.answer(e.token, { kind: 'permission', allow: true, remember: 'once' });
      void (async () => {
        await waitFor(() => processesWith(m).length > 0, 20_000);
        t0 = Date.now();
        await Promise.all([session.cancel(), session.cancel()]);
      })();
    });
    expect(finished(ev)).toHaveLength(1);
    expect(finished(ev)[0]?.report.outcome).toEqual({ kind: 'cancelled' });
    expect(Date.now() - t0).toBeLessThan(6000);
    expect(await waitFor(() => processesWith(m).length === 0, 5000)).toBe(true);
  });

  it('2. the CLI process dies without a result → crashed with its exit code', async () => {
    const m = marker('crash');
    const h = hostFor();
    const session = await start(spec(work(), `Run this command with your shell tool and wait for it to finish: node -e "setTimeout(()=>{},60000)" ${m}`), h);
    const ev = await drain(session, async (e) => {
      await session.answer(e.token, { kind: 'permission', allow: true, remember: 'once' });
      void (async () => {
        await waitFor(() => processesWith(m).length > 0, 20_000);
        // Only the claude.exe this test's supervisor started (its direct child), never any other claude process.
        const sup = h.inner.processes[0]?.pid;
        if (!sup || sup < 0) return;
        const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "ParentProcessId=${sup}" | Select-Object ProcessId,Name | ConvertTo-Json -Compress`], { encoding: 'utf8' }).trim();
        const kids = out ? ([] as { ProcessId: number; Name: string }[]).concat(JSON.parse(out) as never) : [];
        const claude = kids.find((p) => p.Name.toLowerCase() === 'claude.exe');
        if (claude) execFileSync('taskkill.exe', ['/F', '/PID', String(claude.ProcessId)], { stdio: 'ignore' });
      })();
    });
    expect(finished(ev)).toHaveLength(1);
    expect(finished(ev)[0]?.report.outcome).toMatchObject({ kind: 'crashed' });
    expect(await waitFor(() => processesWith(m).length === 0, 5000)).toBe(true);
  });

  it('9 + invalid key. an invalid ANTHROPIC_API_KEY fails at $0 without falling back to the stored login; the key is only under its env var', async () => {
    const h = new ClaudeTestHost({ secrets: { [KEY_REF]: INVALID_KEY } });
    const session = await start(spec(work(), 'Reply with the single word: ok', { auth: { mode: 'api-key' }, secretEnv: [{ envVar: 'ANTHROPIC_API_KEY', secret: KEY_REF }] }), h);
    const ev = await drain(session);
    const report = finished(ev)[0]?.report;
    expect(report?.outcome).toMatchObject({ kind: 'agent-error', category: 'auth' });
    expect(report?.usage?.costUsd ?? 0).toBe(0);
    expect(report?.usage?.outputTokens ?? 0).toBe(0);
    const init = stdoutJson(h).find((m) => m.type === 'system' && m.subtype === 'init') as { apiKeySource?: string } | undefined;
    expect(init?.apiKeySource).toBe('ANTHROPIC_API_KEY'); // the env key, not the stored login
    const env = h.spawns[0]?.env ?? {};
    expect(Object.entries(env).filter(([, v]) => v === INVALID_KEY).map(([k]) => k)).toEqual(['ANTHROPIC_API_KEY']);
    for (const v of ['ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK']) expect(env[v]).toBeUndefined();
    expect(h.spawns.flatMap((s) => s.argv).join(' ')).not.toContain(INVALID_KEY);
    expect(h.logs.map((l) => l.line).join('\n')).not.toContain(INVALID_KEY);
  });
});
