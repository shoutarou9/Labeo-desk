// CLI account check → automatic CLI-login mode, unless the user explicitly chose API key mode.
import { describe, expect, it } from 'vitest';
import type { AgentAdapter } from '../../core/types/adapter';
import type { AgentAccountInfo } from '../../core/types/account';
import type { AgentId } from '../../core/types/primitives';
import { AgentPanel } from './agent-panel';

function setup(account: AgentAccountInfo, stored: unknown) {
  const store = new Map<string, unknown>(stored ? [['claude-code', stored]] : []);
  const calls: string[] = [];
  const auth = {
    hasChoice: (id: AgentId) => store.has(id),
    useSubscriptionLogin: (id: AgentId) => { calls.push(id); store.set(id, { mode: 'subscription-login' }); },
    describe: (id: AgentId) => ({ mode: (store.get(id) as { mode?: 'api-key' | 'subscription-login' } | undefined)?.mode ?? null, hasPastedKey: false, hasSignedInKey: false }),
  };
  const adapter = {
    id: 'claude-code', displayName: 'Claude Code', mark: 'generic',
    authModes: [{ mode: 'subscription-login', legalStatus: 'cleared', userLoginCommand: 'claude auth login' }, { mode: 'api-key', signIn: null }],
    account: async () => account,
  } as unknown as AgentAdapter;
  const panel = new AgentPanel({
    adapters: () => [adapter], probe: async () => null, host: async () => ({}) as never,
    auth: auth as never, signInState: () => ({ status: 'idle' }), allowPendingAuthModes: false,
  });
  return { panel, calls };
}

describe('AgentPanel CLI login', () => {
  it('signed-in CLI with no choice: switches to the CLI login and reports cliSignedIn', async () => {
    const { panel, calls } = setup({ kind: 'signed-in', identifier: 'a@b.c', plan: 'Team' }, null);
    await panel.refreshAccounts();
    expect(calls).toEqual(['claude-code']);
    expect(panel.list()[0]!.auth).toMatchObject({ cliSignedIn: true, mode: 'subscription-login' });
  });
  it('explicit API key mode is kept', async () => {
    const { panel, calls } = setup({ kind: 'signed-in', identifier: null, plan: null }, { mode: 'api-key', secret: null, signIn: null });
    await panel.refreshAccounts();
    expect(calls).toEqual([]);
  });
  it('signed-out CLI: nothing changes', async () => {
    const { panel, calls } = setup({ kind: 'signed-out' }, null);
    await panel.refreshAccounts();
    expect(calls).toEqual([]);
    expect(panel.list()[0]!.auth.cliSignedIn).toBe(false);
  });

  it('account sign-in runs the official login once, then refreshes', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let logins = 0;
    let account: AgentAccountInfo = { kind: 'signed-out' };
    const store = new Map<string, unknown>();
    const calls: string[] = [];
    const adapter = {
      id: 'claude-code', displayName: 'Claude Code', mark: 'generic',
      authModes: [{ mode: 'subscription-login', legalStatus: 'cleared', userLoginCommand: 'claude auth login' }, { mode: 'api-key', signIn: null }],
      account: async () => account,
      accountSession: { signIn: async () => { logins += 1; await gate; account = { kind: 'signed-in', identifier: null, plan: 'Pro' }; return true; }, signOut: async () => true },
    } as unknown as import('../../core/types/adapter').AgentAdapter;
    const panel = new AgentPanel({
      adapters: () => [adapter], probe: async () => null, host: async () => ({}) as never,
      auth: { hasChoice: () => store.size > 0, useSubscriptionLogin: (id: AgentId) => { calls.push(id); store.set(id, { mode: 'subscription-login' }); }, describe: () => ({ mode: null, hasPastedKey: false, hasSignedInKey: false }) } as never,
      signInState: () => ({ status: 'idle' }), allowPendingAuthModes: false,
    });
    const first = panel.accountSignIn('claude-code' as AgentId);
    const second = panel.accountSignIn('claude-code' as AgentId);
    expect(second).toBe(first);
    await Promise.resolve();
    await Promise.resolve();
    expect(logins).toBe(1);
    release();
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(calls).toEqual(['claude-code']);
    expect(panel.accountOf('claude-code' as AgentId)).toMatchObject({ kind: 'signed-in', plan: 'Pro' });
  });
});
