// Readiness and launch must agree (the composer's agentReady vs RunOrchestrator.resolveAuth). The bug: no mode chosen
// in Labeo + the CLI signed in = "ready" in the picker, but the run was blocked with "Sign in again or add an API key".
import { describe, expect, it } from 'vitest';
import type { AgentAdapter } from '../../core/types/adapter';
import type { AgentAvailability } from '../../core/types/agent';
import { CLAUDE_AUTH_MODES } from '../../adapters/claude-code/capabilities';
import { failureFromReport, scrubFailureDetail } from '../../core/lifecycle/run-reducer';
import { RunOrchestrator } from './run-orchestrator';

type Probe = Extract<AgentAvailability, { status: 'ready' }>;
const adapter = { authModes: CLAUDE_AUTH_MODES } as unknown as AgentAdapter;
const probe = (auth: Probe['auth']) => ({ status: 'ready', version: '2.1.0', executable: 'C:\bin\claude.exe', auth, capabilities: {} }) as unknown as Probe;
const signedIn = probe({ kind: 'signed-in', method: 'subscription-login' });
const signedOut = probe({ kind: 'signed-out', loginHint: 'claude auth login' });

function resolve(choice: unknown, p: Probe, allowPendingAuthModes: boolean) {
  const self = { d: { credentials: { authFor: () => choice }, allowPendingAuthModes } };
  return (RunOrchestrator.prototype as unknown as { resolveAuth(this: unknown, a: AgentAdapter, p: Probe, id: string): Record<string, unknown> })
    .resolveAuth.call(self, adapter, p, 'agent-1');
}

describe('resolveAuth', () => {
  it('stable build (allowPendingAuthModes off) + no key + CLI signed in: runs with the CLI login, no key in the env', () => {
    expect(resolve(null, signedIn, false)).toEqual({ ok: true, mode: 'subscription-login', secretEnv: [], source: null });
    expect(resolve(null, signedIn, true)).toEqual({ ok: true, mode: 'subscription-login', secretEnv: [], source: null });
  });
  it('a configured API key still wins (optional alternative)', () => {
    expect(resolve({ mode: 'api-key', secret: 'ref-1', source: 'pasted' }, signedIn, false)).toMatchObject({ ok: true, mode: 'api-key', secretEnv: [{ envVar: 'ANTHROPIC_API_KEY', secret: 'ref-1' }] });
  });
  it('CLI signed out and no key: blocked; the detail tells the user to run `claude auth login` in a terminal', () => {
    expect(resolve(null, signedOut, false)).toMatchObject({ ok: false, failure: { kind: 'auth-required', detail: expect.stringContaining('Run `claude auth login` in your terminal') } });
  });
  it('a vendor CLI login still pending legal review stays gated in a stable build', () => {
    const pending = { authModes: CLAUDE_AUTH_MODES.map((m) => (m.mode === 'subscription-login' ? { ...m, legalStatus: 'pending-legal-review' } : m)) } as unknown as AgentAdapter;
    const self = { d: { credentials: { authFor: () => null }, allowPendingAuthModes: false } };
    const r = (RunOrchestrator.prototype as unknown as { resolveAuth(this: unknown, a: AgentAdapter, p: Probe, id: string): Record<string, unknown> }).resolveAuth.call(self, pending, signedIn, 'agent-1');
    expect(r).toMatchObject({ ok: false, failure: { kind: 'auth-required', detail: expect.stringMatching(/not available in this build/) } });
  });
  it('explicit CLI login choice + signed out: the login command in the detail', () => {
    expect(resolve({ mode: 'subscription-login' }, signedOut, true)).toMatchObject({ ok: false, failure: { detail: expect.stringContaining('claude auth login') } });
  });
});

describe('auth failures keep the agent\'s own error text', () => {
  it('failureFromReport carries a scrubbed detail', () => {
    const f = failureFromReport({ kind: 'agent-error', category: 'auth', message: 'Invalid API key · Please run /login (dev@example.com, key sk-ant-abc123456789)' });
    expect(f).toMatchObject({ kind: 'auth-required', detail: expect.stringContaining('Invalid API key · Please run /login') });
    const d = (f as { detail: string }).detail;
    expect(d).not.toContain('dev@example.com');
    expect(d).not.toContain('sk-ant-abc123456789');
  });
  it('scrubFailureDetail caps length and flattens whitespace', () => {
    expect(scrubFailureDetail('a\n\n b', 300)).toBe('a b');
    expect(scrubFailureDetail('x '.repeat(400)).length).toBeLessThanOrEqual(301);
  });
});
