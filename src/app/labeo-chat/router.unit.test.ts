import { describe, expect, it, vi } from 'vitest';
import type { AgentId } from '../../core/types/primitives';
import { buildRoutingPrompt, parseMention, parseRoutingReply, route, type RouteRole } from './router';

// Ids are placeholders on purpose: routing never depends on which agent is which, only on the role text passed in.
const A = 'agent-a' as AgentId;
const B = 'agent-b' as AgentId;
const roles: RouteRole[] = [
  { agentId: A, name: 'Claude Code', role: '説明・計画・調べもの・ファイルを読む', mentions: ['claude'] },
  { agentId: B, name: 'Cursor', role: 'コードを書く・UIを直す・テストを回す', mentions: ['cursor'] },
];

describe('route: role-based choice', () => {
  it('asks the model with the user-written roles and uses its pick and reason', async () => {
    const ask = vi.fn(async (_prompt: string): Promise<string | null> => `{"agent": "${B}", "reason": "UIの修正だから"}`);
    const r = await route({ text: 'ボタンの色を直して', override: 'auto', roles, ask });
    expect(r).toEqual({ kind: 'chosen', agentId: B, reason: 'UIの修正だから', by: 'model', text: 'ボタンの色を直して' });
    const prompt = ask.mock.calls[0]![0];
    expect(prompt).toContain('コードを書く・UIを直す・テストを回す');
    expect(prompt).toContain('説明・計画・調べもの・ファイルを読む');
    expect(prompt).toContain('ボタンの色を直して');
  });

  it('follows the roles, not the agent: swapping the role text swaps the prompt', () => {
    const swapped = roles.map((r, i) => ({ ...r, role: roles[1 - i]!.role }));
    const p = buildRoutingPrompt('x', swapped);
    expect(p.indexOf(`id: ${A}`)).toBeLessThan(p.indexOf('コードを書く'));
    expect(p.indexOf('コードを書く')).toBeLessThan(p.indexOf(`id: ${B}`));
  });

  it('includes the chat summary when given', () => {
    expect(buildRoutingPrompt('x', roles, 'You: earlier request')).toContain('You: earlier request');
  });

  it('a single agent is chosen without a model call', async () => {
    const ask = vi.fn(async (_prompt: string): Promise<string | null> => null);
    const r = await route({ text: 'hi', override: 'auto', roles: [roles[0]!], ask });
    expect(r).toMatchObject({ kind: 'chosen', agentId: A, by: 'only-agent' });
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('route: unclear → choice card', () => {
  it('model says unclear', async () => {
    const r = await route({ text: 'hmm', override: 'auto', roles, ask: async () => '{"agent":"unclear","reason":"どちらとも言える"}' });
    expect(r).toEqual({ kind: 'unclear', reason: 'どちらとも言える', text: 'hmm' });
  });
  it('model names an unknown agent', async () => {
    const r = await route({ text: 'x', override: 'auto', roles, ask: async () => '{"agent":"someone-else","reason":"r"}' });
    expect(r.kind).toBe('unclear');
  });
  it('model cannot be asked (null) or throws', async () => {
    expect((await route({ text: 'x', override: 'auto', roles, ask: async () => null })).kind).toBe('unclear');
    expect((await route({ text: 'x', override: 'auto', roles, ask: async () => { throw new Error('offline'); } })).kind).toBe('unclear');
  });
  it('garbage reply', async () => {
    expect((await route({ text: 'x', override: 'auto', roles, ask: async () => 'I think maybe' })).kind).toBe('unclear');
  });
  it('no agents at all', async () => {
    expect((await route({ text: 'x', override: 'auto', roles: [], ask: async () => null })).kind).toBe('unclear');
  });
});

describe('route: overrides', () => {
  it('@mention at the start wins over the model and is stripped', async () => {
    const ask = vi.fn(async (_prompt: string): Promise<string | null> => `{"agent":"${A}","reason":"r"}`);
    const r = await route({ text: '@cursor ボタンを直して', override: 'auto', roles, ask });
    expect(r).toEqual({ kind: 'chosen', agentId: B, reason: '', by: 'mention', text: 'ボタンを直して' });
    expect(ask).not.toHaveBeenCalled();
  });
  it('@mention is case-insensitive and beats the chip', async () => {
    const r = await route({ text: '@Claude explain this', override: B, roles, ask: async () => null });
    expect(r).toMatchObject({ agentId: A, by: 'mention', text: 'explain this' });
  });
  it('an unknown @word is just text', () => {
    expect(parseMention('@someone hi', roles)).toBeNull();
    expect(parseMention('mail me @cursor later', roles)).toBeNull();
  });
  it('the composer chip picks the agent without a model call', async () => {
    const ask = vi.fn(async (_prompt: string): Promise<string | null> => null);
    const r = await route({ text: 'do it', override: A, roles, ask });
    expect(r).toMatchObject({ kind: 'chosen', agentId: A, by: 'chip' });
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('parseRoutingReply', () => {
  it('finds JSON inside extra text and keeps the reason to one short line', () => {
    const r = parseRoutingReply(`Sure:\n{"agent":"${A}","reason":"plan\\nand  research"}`, roles);
    expect(r).toEqual({ agentId: A, reason: 'plan and research' });
  });
  it('accepts "<id>: reason" as a fallback', () => {
    expect(parseRoutingReply(`${B}: tests`, roles)).toEqual({ agentId: B, reason: 'tests' });
  });
});

describe('route: Auto routes every turn by its main work', () => {
  // A stand-in for the routing model that follows the role text: code / UI / tests → B (Cursor role), the rest → A.
  const byWork = async (prompt: string): Promise<string | null> => {
    const req = prompt.slice(prompt.indexOf('<<<'), prompt.indexOf('>>>'));
    return /fix|write|test|button|implement/i.test(req) ? `{"agent":"${B}","reason":"code"}` : `{"agent":"${A}","reason":"explain"}`;
  };

  it('a code turn goes to Cursor', async () => {
    expect(await route({ text: 'Fix the button color and add a test', override: 'auto', roles, ask: byWork })).toMatchObject({ kind: 'chosen', agentId: B, by: 'model' });
  });

  it('an explain turn goes to Claude Code', async () => {
    expect(await route({ text: 'Explain how the scheduler works', override: 'auto', roles, ask: byWork })).toMatchObject({ kind: 'chosen', agentId: A, by: 'model' });
  });

  it('one conversation switches agents turn by turn (nothing is kept between turns)', async () => {
    const turns = ['Plan the settings page', 'Implement the settings page', 'Explain what changed', 'Run the tests'];
    const picked: AgentId[] = [];
    let summary = '';
    for (const text of turns) {
      const r = await route({ text, override: 'auto', roles, summary, ask: byWork });
      if (r.kind !== 'chosen') throw new Error('expected a pick');
      picked.push(r.agentId);
      summary += `You: ${text}\n`;
    }
    expect(picked).toEqual([A, B, A, B]);
  });

  it('Cursor unavailable → Claude Code takes the turn, and the result says why (no silent fallback)', async () => {
    const unavailable = vi.fn(async (id: AgentId) => (id === B ? 'not-installed' as const : null));
    const r = await route({ text: 'Fix the button', override: 'auto', roles, ask: byWork, unavailable });
    expect(r).toMatchObject({ kind: 'chosen', agentId: A, by: 'model', fallback: { from: B, reason: 'not-installed' } });
  });

  it('a usable pick has no fallback; the check runs for the picked agent only', async () => {
    const unavailable = vi.fn(async (_id: AgentId) => null);
    const r = await route({ text: 'Fix the button', override: 'auto', roles, ask: byWork, unavailable });
    expect(r).toMatchObject({ kind: 'chosen', agentId: B });
    expect(r).not.toHaveProperty('fallback');
    expect(unavailable.mock.calls.map((c) => c[0])).toEqual([B]);
  });

  it('no agent can run → none (the chat shows the no-agent notice)', async () => {
    const r = await route({ text: 'Fix the button', override: 'auto', roles, ask: byWork, unavailable: async () => 'not-ready' });
    expect(r).toMatchObject({ kind: 'none', agentId: B, reason: 'not-ready' });
  });

  it('a check that throws counts as not ready', async () => {
    const r = await route({ text: 'Fix it', override: 'auto', roles, ask: byWork, unavailable: async (id) => { if (id === B) throw new Error('probe'); return null; } });
    expect(r).toMatchObject({ agentId: A, fallback: { from: B, reason: 'not-ready' } });
  });
});

describe('route: non-coding requests', () => {
  const team: RouteRole[] = [
    { agentId: A, name: 'Research', role: 'Researches competitors and writes reports', mentions: [] },
    { agentId: B, name: 'Frontend', role: 'Owns UI and styling', mentions: [] },
  ];
  it('the prompt does not frame the team as coding agents', () => {
    const p = buildRoutingPrompt('Write a market summary', team);
    expect(p).not.toMatch(/coding agents/);
    expect(p).toMatch(/research, writing, planning, design, coding/);
  });
  it('a writing / research request is routed to the matching role without errors', async () => {
    const ask = vi.fn(async (_p: string): Promise<string | null> => `{"agent": "${A}", "reason": "research and writing"}`);
    const r = await route({ text: 'Compare three competitors and write a one-page summary', override: 'auto', roles: team, ask });
    expect(r).toMatchObject({ kind: 'chosen', agentId: A, by: 'model' });
  });
});
