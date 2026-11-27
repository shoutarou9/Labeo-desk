// Shared adapter contract suite (docs/05 "Contract tests"). Every adapter runs it; M1 runs it for the fake adapter.
// Numbers match docs/05. Tests 13 (sign-in driver) and 15 (folder grants) are adapter-specific and live with M3/M4.
import { describe, expect, it } from 'vitest';
import type { AgentAdapter, AgentEvent, AgentSession, RunSpec } from '../../core/types/adapter';
import type { AbsolutePath, AgentDecisionToken, ContentHash, RunId, SecretRef } from '../../core/types/primitives';
import type { LabeoMcpEndpoint } from '../../core/types/mcp';
import type { ResolvedRuleBundle } from '../../core/types/rules';
import { guardSession } from '../../core/lifecycle/session-guard';
import type { RecordingHost, SpawnRecord } from './contract-host';

export interface ContractTarget {
  readonly name: string;
  readonly adapter: () => AgentAdapter;
  readonly host: (secrets: Record<string, string>) => RecordingHost;
  /** Instruction that makes the agent play a scenario (fake: "scenario:<name>"; real adapters: a recorded fixture). */
  readonly scenario: (name: string) => string;
  /** An adapter whose capabilities can't confine writes, for test 6. Null = this adapter can always confine. */
  readonly unconfinedAdapter: (() => AgentAdapter) | null;
  /** Whether the agent was started with a shell (test 14), read from how it was spawned. */
  readonly shellOf: (spawn: SpawnRecord) => 'on' | 'off';
  /** Whether the Labeo MCP endpoint was attached to the agent (test 11), read from how it was spawned. */
  readonly mcpAttached: (spawn: SpawnRecord, endpoint: LabeoMcpEndpoint) => boolean;
  /** The Labeo MCP endpoint for tests 7 and 11. Default: a placeholder that no agent connects to. */
  readonly mcpEndpoint?: () => LabeoMcpEndpoint;
  /** Grace (ms) within which a cancelled run must report `finished(cancelled)` (test 3). Default 5 s. */
  readonly cancelWithinMs?: number;
  /** A fresh, existing task folder for each run (hosts that start real processes need one). Default: a fixed fake path. */
  readonly workdir?: () => string;
}

export const SECRET_REF = 'ss:test-key' as SecretRef;
export const SECRET_VALUE = 'sk-fake-SECRET-value-0123456789';
export const MCP_TOKEN = 'f'.repeat(48);
const placeholderEndpoint: LabeoMcpEndpoint = {
  serverName: 'labeo', transport: 'stdio', command: 'C:\\Labeo\\labeo-supervisor.exe' as AbsolutePath, args: ['mcp-relay'],
  env: { LABEO_MCP_PIPE: '\\\\.\\pipe\\labeo-run-1', LABEO_MCP_TOKEN: MCP_TOKEN }, tools: ['labeo_report_progress'],
};
const emptyBundle: ResolvedRuleBundle = { sources: [], rules: [], directives: [{ kind: 'explanation-block', formatVersion: 1, depth: 'brief' }], hash: 'h0' as ContentHash };

export function runSpec(adapter: AgentAdapter, over: Partial<RunSpec> & { instruction?: string } = {}): RunSpec {
  const apiKey = adapter.authModes.find((m) => m.mode === 'api-key');
  if (!apiKey || apiKey.mode !== 'api-key') throw new Error('no api-key offer');
  const { instruction, ...rest } = over;
  return {
    runId: 'run-1' as RunId, workdir: 'D:\\work\\.labeo\\task-1' as AbsolutePath,
    mode: { kind: 'fresh', instruction: instruction ?? 'scenario:simple' },
    rules: adapter.materializeRules(emptyBundle, capsOf()),
    auth: { mode: 'api-key' }, labeoMcp: null, model: null,
    secretEnv: [{ envVar: apiKey.envVar, secret: SECRET_REF }], limits: { wallClockMs: 60_000, idleMs: 30_000 },
    ...rest,
  };
}
const capsOf = () => ({ transport: 'cli-json-lines', ruleChannels: [] }) as never;

const specFor = (t: ContractTarget, adapter: AgentAdapter, over: Parameters<typeof runSpec>[1] = {}) =>
  runSpec(adapter, { ...(t.workdir ? { workdir: t.workdir() as AbsolutePath } : {}), ...over });

async function startGuarded(t: ContractTarget, over: Parameters<typeof runSpec>[1] = {}) {
  const adapter = t.adapter();
  const host = t.host({ [SECRET_REF]: SECRET_VALUE });
  const r = await adapter.start(specFor(t, adapter, over), host);
  if (!r.ok) throw new Error(`start failed: ${JSON.stringify(r.error)}`);
  const session = guardSession(r.value, host.lastExited, () => host.now());
  return { adapter, host, session };
}

/** Reads events until the stream ends. `onDecision` answers decision-needed events. */
async function drain(session: AgentSession, onDecision?: (e: Extract<AgentEvent, { kind: 'decision-needed' }>) => Promise<void>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of session.events) {
    out.push(e);
    if (e.kind === 'decision-needed' && onDecision) await onDecision(e);
  }
  return out;
}
const finishedOf = (events: AgentEvent[]) => events.filter((e): e is Extract<AgentEvent, { kind: 'finished' }> => e.kind === 'finished');

export function defineAdapterContract(t: ContractTarget) {
  const endpoint = () => t.mcpEndpoint?.() ?? placeholderEndpoint;
  describe(`adapter contract: ${t.name}`, () => {
    const caps = async () => { const a = t.adapter(); const p = await a.probe(t.host({})); if (p.status !== 'ready') throw new Error('probe not ready'); return p.capabilities; };

    it('1. exactly one finished, last, even if the agent keeps talking', async () => {
      for (const s of ['simple', 'after-finished']) {
        const { session } = await startGuarded(t, { instruction: t.scenario(s) });
        const ev = await drain(session);
        expect(finishedOf(ev)).toHaveLength(1);
        expect(ev.at(-1)?.kind).toBe('finished');
      }
    });

    it('2. process exit without finished → crashed with the exit code', async () => {
      const { session } = await startGuarded(t, { instruction: t.scenario('crash') });
      const f = finishedOf(await drain(session));
      expect(f).toHaveLength(1);
      expect(f[0]?.report.outcome).toEqual({ kind: 'crashed', exitCode: 3 });
    });

    it('3. cancel is idempotent; finished(cancelled) within the grace period, also when the agent ignores the interrupt', async () => {
      for (const s of ['hang', 'hang-ignore-interrupt']) {
        const { session } = await startGuarded(t, { instruction: t.scenario(s) });
        const all = drain(session);
        await new Promise((r) => setTimeout(r, 20));
        const t0 = Date.now();
        await Promise.all([session.cancel(), session.cancel(), session.cancel()]);
        const f = finishedOf(await all);
        expect(f, s).toHaveLength(1);
        expect(f[0]?.report.outcome, s).toEqual({ kind: 'cancelled' });
        expect(Date.now() - t0, s).toBeLessThan(t.cancelWithinMs ?? 5_000);
      }
    });

    it('4. answer with an unknown token → unknown-token; a second answer → error', async () => {
      const c = await caps();
      const { session } = await startGuarded(t, { instruction: t.scenario(c.approvals.live === 'yes' ? 'approval' : 'simple') });
      const bad = await session.answer('nope' as AgentDecisionToken, { kind: 'permission', allow: true });
      expect(bad).toEqual({ ok: false, error: { kind: 'unknown-token', token: 'nope' } });
      await drain(session, async (e) => {
        expect((await session.answer(e.token, { kind: 'permission', allow: true })).ok).toBe(true);
        expect((await session.answer(e.token, { kind: 'permission', allow: true })).ok).toBe(false);
      });
    });

    it('5. materializeRules is pure and writes only untracked Labeo paths', () => {
      const a = t.adapter();
      const bundle: ResolvedRuleBundle = { ...emptyBundle, rules: [{ kind: 'style', id: 'r1' as never, title: 'Spacing', body: '4/8/12', appliesTo: ['**/*.tsx'] }], hash: 'h1' as ContentHash };
      const one = a.materializeRules(bundle, capsOf());
      const two = a.materializeRules(bundle, capsOf());
      expect(two).toEqual(one);
      for (const f of one.files) {
        expect(f.path.includes('..')).toBe(false);
        // Never a user's own instruction file; inside an agent's rules folder only Labeo-named files (labeo-*).
        expect(['CLAUDE.md', 'AGENTS.md'].includes(f.path)).toBe(false);
        if (f.path.startsWith('.cursor/rules/')) expect(f.path.split('/').at(-1)?.startsWith('labeo-')).toBe(true);
        expect(/^\.labeo\/|labeo-/.test(f.path)).toBe(true);
      }
    });


    it('7. no secret in argv or logged lines (API key and Labeo MCP token)', async () => {
      const mcp = endpoint();
      const token = mcp.env.LABEO_MCP_TOKEN ?? MCP_TOKEN;
      const { host, session } = await startGuarded(t, { labeoMcp: mcp, instruction: t.scenario('simple') });
      await drain(session);
      for (const s of host.spawns) {
        const argv = s.argv.join(' ');
        expect(argv).not.toContain(SECRET_VALUE);
        expect(argv).not.toContain(MCP_TOKEN);
      }
      const logs = host.logs.map((l) => l.line).join('\n');
      expect(logs).not.toContain(SECRET_VALUE);
      expect(logs).not.toContain(MCP_TOKEN);
    });

    it('8. unknown lines become warnings, not crashes', async () => {
      const { session } = await startGuarded(t, { instruction: t.scenario('unknown-lines') });
      const ev = await drain(session);
      expect(ev.filter((e) => e.kind === 'warning').length).toBeGreaterThanOrEqual(2);
      expect(finishedOf(ev)[0]?.report.outcome).toEqual({ kind: 'completed' });
    });

    it('9. auth modes: key only under envVar, conflicting vars absent; subscription strips keys; start never logs in', async () => {
      const a = t.adapter();
      const offer = a.authModes.find((m) => m.mode === 'api-key');
      if (!offer || offer.mode !== 'api-key') throw new Error('no api-key offer');
      const host = t.host({ [SECRET_REF]: SECRET_VALUE });
      const r = await a.start(specFor(t, a), host);
      if (!r.ok) throw new Error('start failed');
      await drain(guardSession(r.value, host.lastExited, () => host.now()));
      const env = host.spawns[0]?.env ?? {};
      expect(env[offer.envVar]).toBe(SECRET_VALUE);
      expect(Object.entries(env).filter(([, v]) => v === SECRET_VALUE).map(([k]) => k)).toEqual([offer.envVar]);
      for (const v of offer.conflictingEnvVars) expect(env[v]).toBeUndefined();
      const sub = a.authModes.find((m) => m.mode === 'subscription-login');
      if (sub && sub.mode === 'subscription-login') {
        const h2 = t.host({ [SECRET_REF]: SECRET_VALUE });
        const r2 = await a.start(specFor(t, a, { auth: { mode: 'subscription-login' } }), h2);
        if (!r2.ok) throw new Error('start failed');
        await drain(guardSession(r2.value, h2.lastExited, () => h2.now()));
        for (const v of sub.strippedEnvVars) expect(h2.spawns[0]?.env[v]).toBeUndefined();
        expect(Object.values(h2.spawns[0]?.env ?? {})).not.toContain(SECRET_VALUE);
      }
      if ('signInCalls' in a) expect((a as { signInCalls: () => number }).signInCalls()).toBe(0);
    });

    it('10. approvals round trip: decision-needed → answer → the agent continues', async (ctx) => {
      const c = await caps();
      if (c.approvals.live !== 'yes') return ctx.skip(); // skipped by capability: approvals.live = no (docs/12)
      const { session } = await startGuarded(t, { instruction: t.scenario('approval') });
      const ev = await drain(session, async (e) => { await session.answer(e.token, { kind: 'permission', allow: true }); });
      expect(ev.filter((e) => e.kind === 'decision-needed')).toHaveLength(1);
      expect(finishedOf(ev)[0]?.report.finalMessage).toBe('allowed');
    });

    it('11. Labeo MCP is attached when set, and labeo_* calls never produce decision-needed', async () => {
      const mcp = endpoint();
      const { host, session } = await startGuarded(t, { labeoMcp: mcp, instruction: t.scenario('labeo-tool') });
      const ev = await drain(session);
      const spawn = host.spawns[0];
      if (!spawn) throw new Error('nothing spawned');
      expect(t.mcpAttached(spawn, mcp)).toBe(true);
      for (const [k, v] of Object.entries(mcp.env)) expect(spawn.env[k]).toBe(v);
      expect(ev.filter((e) => e.kind === 'decision-needed')).toHaveLength(0);
      expect(finishedOf(ev)[0]?.report.finalMessage).toBe('progress reported');
    });

    it('12. exactly one api-key offer; signIn is set exactly when that offer has signIn', () => {
      const a = t.adapter();
      const keys = a.authModes.filter((m) => m.mode === 'api-key');
      expect(keys).toHaveLength(1);
      const offer = keys[0];
      expect(offer && offer.mode === 'api-key' && offer.signIn !== null).toBe(a.signIn !== null);
    });

  });
}
