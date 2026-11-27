import { describe, expect, it } from 'vitest';
import { defineAdapterContract, runSpec } from '../contract-tests/suite';
import { ContractHost } from '../contract-tests/contract-host';
import { createFakeAdapter } from './fake-adapter';
import { guardSession } from '../../core/lifecycle/session-guard';

// Both capability profiles run the whole suite: `live` (like Claude Code) and `no-live` (like Cursor).
for (const profile of ['live', 'no-live'] as const) {
  defineAdapterContract({
    name: `fake (${profile})`,
    adapter: () => createFakeAdapter({ profile, graceMs: 200 }),
    host: (secrets) => new ContractHost(secrets),
    scenario: (name) => `scenario:${name}`,
    unconfinedAdapter: () => createFakeAdapter({ profile: 'unconfined', graceMs: 200 }),
    shellOf: (s) => (s.spec.args[s.spec.args.indexOf('--shell') + 1] === 'off' ? 'off' : 'on'),
    mcpAttached: (s, e) => s.argv.includes(e.command),
  });
}

describe('fake adapter specifics', () => {
  it('no-live: permission requests are denied by the pre-applied policy, never surfaced', async () => {
    const a = createFakeAdapter({ profile: 'no-live', graceMs: 200 });
    const host = new ContractHost({ 'ss:test-key': 'v' });
    const r = await a.start(runSpec(a, { instruction: 'scenario:approval' }), host);
    if (!r.ok) throw new Error('start failed');
    const events = [];
    for await (const e of guardSession(r.value, host.lastExited, () => host.now()).events) events.push(e);
    expect(events.some((e) => e.kind === 'decision-needed')).toBe(false);
    expect(events.at(-1)).toMatchObject({ kind: 'finished', report: { finalMessage: 'denied' } });
  });
  it('live: structured questions become choice decisions', async () => {
    const a = createFakeAdapter({ profile: 'live', graceMs: 200 });
    const host = new ContractHost({ 'ss:test-key': 'v' });
    const r = await a.start(runSpec(a, { instruction: 'scenario:question' }), host);
    if (!r.ok) throw new Error('start failed');
    const s = guardSession(r.value, host.lastExited, () => host.now());
    let final: string | null = null;
    for await (const e of s.events) {
      if (e.kind === 'decision-needed' && e.prompt.kind === 'choice') await s.answer(e.token, { kind: 'choice', optionId: e.prompt.options[1]?.id ?? '' });
      if (e.kind === 'finished') final = e.report.finalMessage;
    }
    expect(final).toBe('chose hello');
  });
});
