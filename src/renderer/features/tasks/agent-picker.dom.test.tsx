// @vitest-environment happy-dom
// Composer agent picker: an agent logged in through its own CLI is selectable; an agent with no key and no login is
// dimmed, not selectable, and shows the reason. Readiness comes from the shared agentReady() helper.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { AgentView } from '../../../core/types/task-view';
import { installFakeApi } from '../../fake-api.test-util';
import { ChatDraftView } from './ChatDraftView';
import { agentReady } from './agent-ready';

function agent(id: string, over: Partial<Omit<AgentView, 'auth'>> & { auth?: Partial<AgentView['auth']> } = {}): AgentView {
  const { auth, ...rest } = over;
  return {
    id: id as AgentView['id'], displayName: id, mark: 'generic', availability: { status: 'ready', version: '1.0.0' } as AgentView['availability'],
    ...rest,
    auth: {
      mode: null, hasPastedKey: false, offersSignIn: false, signIn: { status: 'idle' }, offersAccount: true,
      offersAccountSession: true, cliSignedIn: false, subscriptionAllowed: true, subscriptionLoginCommand: null, ...auth,
    },
  } as AgentView;
}

const project = { id: 'p1', name: 'shop', repoRoot: 'C:\shop', hasGit: true } as never;

describe('agentReady', () => {
  it('CLI-logged-in agent with no mode chosen is ready', () => {
    expect(agentReady(agent('claude-agent', { auth: { cliSignedIn: true } })).ok).toBe(true);
  });
  it('no key and no login: not signed in', () => {
    const r = agentReady(agent('claude-agent'));
    expect(r.ok).toBe(false);
    expect(r.short).toBe('Not signed in');
  });
  it('does not throw when auth fields are missing (older main / mismatched build): not signed in', () => {
    const a = { ...agent('claude-agent'), auth: undefined } as unknown as AgentView;
    expect(agentReady(a)).toMatchObject({ ok: false, short: 'Not signed in' });
    const b = { ...agent('claude-agent'), auth: { mode: null } } as unknown as AgentView; // no signIn, no cliSignedIn
    expect(agentReady(b).ok).toBe(false);
  });
  it('CLI signed in but this build does not allow CLI login: not ready, API key needed (matches the run)', () => {
    const r = agentReady(agent('claude-agent', { auth: { cliSignedIn: true, subscriptionAllowed: false } }));
    expect(r).toMatchObject({ ok: false, short: 'API key needed' });
    expect(r.why).toMatch(/API key/);
  });
  it('CLI not signed in and no key: the reason says to run the CLI login in a terminal', () => {
    const r = agentReady(agent('claude-agent', { auth: { subscriptionLoginCommand: 'claude auth login' } }));
    expect(r).toMatchObject({ ok: false, short: 'Not signed in' });
    expect(r.why).toContain('claude auth login');
  });
  it('still checking: no long reason yet', () => {
    const r = agentReady(agent('claude-agent', { availability: null }));
    expect(r).toEqual({ ok: false, why: null, short: 'Checking…' });
  });
  it('not installed', () => {
    const r = agentReady(agent('codex', { availability: { status: 'not-installed' } as AgentView['availability'] }));
    expect(r).toMatchObject({ ok: false, short: 'Not installed' });
  });
});

describe('ChatDraftView model menu: which agents are listed', () => {
  beforeEach(() => { installFakeApi(); });
  afterEach(cleanup);

  const agents = () => [
    agent('claude-agent', { displayName: 'Claude Code', mark: 'claude', auth: { cliSignedIn: true } }),
    agent('cursor', { displayName: 'Cursor', mark: 'cursor' }),
    agent('fake', { displayName: 'Fake', auth: { cliSignedIn: true } }),
  ];
  const groups = () => [...screen.getByTestId('draft-model-menu').querySelectorAll('[data-testid^="draft-model-agent-"][role="menuitem"]')];

  it('lists Auto and one row per connected agent with its brand mark; no separate agent menu', () => {
    render(<ChatDraftView project={project} agents={agents()} onStarted={() => {}} />);
    expect(screen.queryByTestId('draft-agent')).toBeNull();
    const trigger = screen.getByTestId('draft-model');
    expect(trigger.getAttribute('data-agent')).toBe('auto');
    fireEvent.click(trigger);
    expect(screen.getByTestId('draft-model-option-auto').getAttribute('aria-checked')).toBe('true');
    expect(groups().map((g) => g.querySelector('.agent-picker-option-name')?.textContent)).toEqual(['Claude Code', 'Fake']); // Cursor is not signed in
    expect(groups().map((g) => g.querySelector('[data-testid="agent-mark"]')?.getAttribute('data-mark'))).toEqual(['claude', 'generic']);
    expect(screen.queryByTestId('draft-agent-why')).toBeNull();
  });

  it('no connected agent: says why and cannot send', () => {
    render(<ChatDraftView project={project} agents={[agent('cursor', { displayName: 'Cursor', mark: 'cursor' })]} onStarted={() => {}} />);
    expect(screen.getByTestId('draft-agent-why').textContent).toBe(agentReady(agent('cursor')).why);
    fireEvent.change(screen.getByTestId('draft-composer'), { target: { value: 'hai' } });
    expect((screen.getByTestId('draft-send') as HTMLButtonElement).disabled).toBe(true);
  });
});
