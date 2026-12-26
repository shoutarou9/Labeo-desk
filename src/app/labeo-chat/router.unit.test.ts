import { describe, expect, it } from 'vitest';
import type { AgentId } from '../../core/types/primitives';
import { parseMention, route, type RouteAgent } from './router';

const claude = 'agent-one' as AgentId;
const cursor = 'agent-two' as AgentId;
const agents: RouteAgent[] = [{ agentId: claude, mentions: ['claude'] }, { agentId: cursor, mentions: ['cursor'] }];

describe('parseMention', () => {
  it('matches a leading @word against mentions and ids, case-insensitively', () => {
    expect(parseMention('@Cursor fix the button', agents)).toEqual({ agentId: cursor, rest: 'fix the button' });
    expect(parseMention('@agent-one hi', agents)).toEqual({ agentId: claude, rest: 'hi' });
    expect(parseMention('please @cursor', agents)).toBeNull();
    expect(parseMention('@nobody hi', agents)).toBeNull();
  });
});

describe('route', () => {
  it('a mention wins over the picker', async () => {
    expect(await route({ text: '@claude explain', override: cursor, agents })).toEqual({ kind: 'chosen', agentId: claude, by: 'mention', text: 'explain' });
  });

  it('the picker picks the agent', async () => {
    expect(await route({ text: ' fix it ', override: cursor, agents })).toEqual({ kind: 'chosen', agentId: cursor, by: 'chip', text: 'fix it' });
  });

  it('an unknown pick or no agents: none', async () => {
    expect(await route({ text: 'x', override: 'gone' as AgentId, agents })).toEqual({ kind: 'none', text: 'x' });
    expect(await route({ text: 'x', override: cursor, agents: [] })).toEqual({ kind: 'none', text: 'x' });
  });

  it('falls back visibly when the picked agent cannot run, and says none when nobody can', async () => {
    const r = await route({ text: 'x', override: claude, agents, unavailable: async (id) => (id === claude ? 'usage-limit' : null) });
    expect(r).toEqual({ kind: 'chosen', agentId: cursor, by: 'chip', text: 'x', fallback: { from: claude, reason: 'usage-limit' } });
    expect(await route({ text: 'x', override: claude, agents, unavailable: async () => 'not-ready' })).toEqual({ kind: 'none', text: 'x' });
    const thrown = await route({ text: 'x', override: claude, agents, unavailable: async (id) => { if (id === claude) throw new Error('probe'); return null; } });
    expect(thrown).toMatchObject({ agentId: cursor, fallback: { from: claude, reason: 'not-ready' } });
  });
});
