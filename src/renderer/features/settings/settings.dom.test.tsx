// @vitest-environment happy-dom
// Settings: Cursor-like nav, Sign in with Cursor states, API key expand, search. No notifications section.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AgentView } from '../../../core/types/task-view';
import type { VendorSignInState } from '../../../core/types/signin';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { Settings } from './Settings';
import { rememberSettingsSection } from './sections';

let api: FakeApi;
beforeEach(() => {
  api = installFakeApi();
  rememberSettingsSection('general');
  api.respond('agents:accounts', [{ agentId: 'cursor' as never, account: { kind: 'signed-in', identifier: 'someone@example.com', plan: 'Pro+' } }]);
  api.respond('labeo:roles', ROLES);
});

const role = (agentId: string, displayName: string, mark: string, mention: string, custom = false) => ({
  agentId, displayName, mark, role: custom ? 'My custom role' : `Default role for ${displayName}`, defaultRole: `Default role for ${displayName}`, custom, mentions: [mention],
}) as never;
const ROLES = [role('cursor', 'Cursor', 'cursor', 'cursor'), role('claude-code', 'Claude Code', 'claude', 'claude', true)];
afterEach(() => cleanup());

const AT = '2026-11-20T10:00:00.000Z' as never;
const URL = 'https://cursor.example/login?code=secret-login-code';
const credential = { ref: 'cm:cursor', keyName: 'Labeo - PC', backendUrl: 'https://api.example', expiresAt: AT } as never;
const cursor = (signIn: VendorSignInState, hasPastedKey = false): AgentView => ({
  id: 'cursor' as never, displayName: 'Cursor', mark: 'cursor', availability: { status: 'ready', version: '1.4.0' } as never, models: [{ id: null, label: 'Default' }],
  auth: { mode: 'api-key', hasPastedKey, offersSignIn: true, offersAccount: true, offersAccountSession: false, cliSignedIn: false, signIn, subscriptionAllowed: false, subscriptionLoginCommand: null },
});

const STATES: [VendorSignInState, string, string[], string][] = [
  [{ status: 'idle' }, 'Not signed in.', ['sign-in'], 'not-connected'],
  [{ status: 'waiting-for-browser', since: AT, loginUrl: URL, giveUpAt: AT }, 'Finish signing in on the Cursor page.', ['open-login'], 'not-connected'],
  [{ status: 'verifying', since: AT }, 'Checking the key…', [], 'not-connected'],
  [{ status: 'succeeded', since: AT, credential }, 'API key from sign-in · Pro+', ['sign-out'], 'connected'],
  [{ status: 'failed', since: AT, reason: 'api-key-blocked' }, 'Sign-in didn’t finish. You signed in, but your team doesn’t allow API keys.', ['sign-in'], 'attention'],
  [{ status: 'expired', since: AT, credential }, 'Your sign-in expired. Sign in again.', ['sign-in'], 'attention'],
];

/** Exactly one status pill per card, and it is one of the three states. */
function onlyStatus(agentId: string): string {
  const pills = screen.getByTestId(`agent-${agentId}`).querySelectorAll('[data-testid^="agent-status-"]');
  expect(pills).toHaveLength(1);
  expect(['Connected', 'Not connected', 'Needs attention']).toContain(pills[0]!.textContent);
  expect(screen.getByTestId(`agent-${agentId}`).textContent).not.toMatch(/Signed in|Not signed in.*Signed in/);
  return pills[0]!.getAttribute('data-status')!;
}

const openMenu = (agentId: string) => { fireEvent.click(screen.getByTestId(`agent-menu-${agentId}`)); return screen.getByTestId(`agent-menu-list-${agentId}`); };

describe('settings: nav, search, last section', () => {
  it('switches sections from the left nav and remembers the last one', async () => {
    const { unmount } = render(<Settings agents={[]} projects={[]} onChange={() => {}} section="general" />);
    expect(screen.getByTestId('settings-nav-general').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('appearance')).toBeTruthy();
    fireEvent.click(screen.getByTestId('settings-nav-keyboard'));
    expect(screen.getByTestId('settings-nav-keyboard').getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByTestId('shortcuts')).toBeTruthy();
    unmount();
    render(<Settings agents={[]} projects={[]} onChange={() => {}} />);
    expect(screen.getByTestId('settings-nav-keyboard').getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByTestId('settings-nav-notifications')).toBeNull();
  });

  it('search filters nav items and rows by label/description', async () => {
    render(<Settings agents={[cursor({ status: 'idle' })]} projects={[{ id: 'p1', name: 'shop', repoRoot: 'D:\\shop', folderGrants: [] } as never]} onChange={() => {}} section="general" />);
    fireEvent.change(screen.getByTestId('settings-search'), { target: { value: 'D:\\shop' } });
    expect(screen.getByTestId('settings-nav-projects')).toBeTruthy();
    expect(screen.queryByTestId('settings-nav-general')).toBeNull();
    // The removed notification switches are not searchable any more.
    fireEvent.change(screen.getByTestId('settings-search'), { target: { value: 'Needs my answer' } });
    expect(screen.queryByTestId('settings-nav-notifications')).toBeNull();
    expect(screen.queryByTestId('notif-needs-answer')).toBeNull();
  });
});

describe('settings: Sign in with Cursor', () => {
  it('shows each of the six states pushed from main as one status and one line, with only the buttons that state allows; never the login URL', async () => {
    render(<Settings agents={[cursor({ status: 'idle' })]} projects={[]} onChange={() => {}} section="agents" />);
    for (const [state, text, buttons, status] of STATES) {
      act(() => api.pushSignIn({ agentId: 'cursor' as never, state }));
      await waitFor(() => expect(screen.getByTestId('signin-cursor').getAttribute('data-state')).toBe(state.status));
      await waitFor(() => expect(screen.getByTestId('signin-line-cursor').textContent).toContain(text));
      expect(onlyStatus('cursor'), state.status).toBe(status);
      const box = screen.getByTestId('signin-cursor');
      for (const b of ['sign-in', 'open-login', 'sign-out']) expect(box.querySelector(`[data-testid="${b}"]`) !== null, `${state.status}: ${b}`).toBe(buttons.includes(b));
      expect(document.body.innerHTML).not.toContain('secret-login-code');
      expect(document.body.innerHTML).not.toContain('someone@example.com');
    }
  });

  it('the buttons call main; "Open sign-in page" asks main to open it (the renderer never has the URL)', async () => {
    render(<Settings agents={[cursor({ status: 'idle' })]} projects={[]} onChange={() => {}} section="agents" />);
    fireEvent.click(screen.getByTestId('sign-in'));
    await waitFor(() => expect(api.calls.map((c) => c.channel)).toContain('agents:sign-in'));
    act(() => api.pushSignIn({ agentId: 'cursor' as never, state: { status: 'waiting-for-browser', since: AT, loginUrl: URL, giveUpAt: AT } }));
    fireEvent.click(await screen.findByTestId('open-login'));
    await waitFor(() => expect(api.calls.at(-1)).toEqual({ channel: 'agents:open-login', req: { agentId: 'cursor' } }));
  });

  it('the card menu holds "Use an API key" and "View usage"; a pasted key is sent once and never shown back', async () => {
    let saved = false;
    const { rerender } = render(<Settings agents={[cursor({ status: 'idle' })]} projects={[]} onChange={() => { saved = true; }} section="agents" />);
    const menu = openMenu('cursor');
    expect(menu.textContent).toContain('Use an API key');
    expect(menu.textContent).toContain('View usage');
    fireEvent.click(screen.getByTestId('menu-key-edit-cursor'));
    fireEvent.change(screen.getByTestId('key-cursor'), { target: { value: 'key_live_0123456789abcdef' } });
    fireEvent.click(screen.getByTestId('key-save-cursor'));
    await waitFor(() => expect(saved).toBe(true));
    expect(api.calls.filter((c) => c.channel === 'agents:paste-key')).toEqual([{ channel: 'agents:paste-key', req: { agentId: 'cursor', key: 'key_live_0123456789abcdef' } }]);
    await waitFor(() => expect(screen.queryByTestId('key-cursor')).toBeNull());
    rerender(<Settings agents={[cursor({ status: 'idle' }, true)]} projects={[]} onChange={() => {}} section="agents" />);
    expect(screen.getByTestId('signin-line-cursor').textContent).toContain('API key');
    expect(onlyStatus('cursor')).toBe('connected');
    expect(openMenu('cursor').textContent).toContain('Change API key');
    expect(document.body.innerHTML).not.toContain('0123456789abcdef');
  });

  it('after a restart, a saved sign-in shows one "Connected" status and the key from sign-in', () => {
    const a = cursor({ status: 'succeeded', since: AT, credential });
    render(<Settings agents={[{ ...a, auth: { ...a.auth, hasSignedInKey: true } }]} projects={[]} onChange={() => {}} section="agents" />);
    expect(onlyStatus('cursor')).toBe('connected');
    expect(screen.getByTestId('signin-line-cursor').textContent).toContain('API key from sign-in');
    expect(screen.getByTestId('agent-cursor').textContent).not.toContain('Not signed in');
    expect(screen.getByTestId('signin-cursor').getAttribute('data-state')).toBe('succeeded');
  });

  it('a sign-in whose key could not be saved says so and needs attention', () => {
    render(<Settings agents={[cursor({ status: 'failed', since: AT, reason: 'save-failed' })]} projects={[]} onChange={() => {}} section="agents" />);
    expect(screen.getByTestId('agent-cursor').textContent).toContain('couldn’t save the key in Windows Credential Manager');
    expect(onlyStatus('cursor')).toBe('attention');
    expect(screen.getByTestId('sign-in')).toBeTruthy();
  });

  it('a pasted key that fails to save shows a clear error instead of nothing', async () => {
    api.respond('agents:paste-key', () => { throw new Error('store failed'); });
    render(<Settings agents={[cursor({ status: 'idle' })]} projects={[]} onChange={() => {}} section="agents" />);
    openMenu('cursor');
    fireEvent.click(screen.getByTestId('menu-key-edit-cursor'));
    fireEvent.change(screen.getByTestId('key-cursor'), { target: { value: 'key_live_0123456789abcdef' } });
    fireEvent.click(screen.getByTestId('key-save-cursor'));
    const err = await screen.findByTestId('key-error-cursor');
    expect(err.getAttribute('role')).toBe('alert');
    expect(err.textContent).toContain('Labeo couldn’t save the key in Windows Credential Manager. Try again.');
    expect(err.textContent).not.toContain('0123456789abcdef');
    expect(screen.getByTestId('key-cursor')).toBeTruthy(); // the form stays open to try again
  });
});

describe('settings: agents page structure', () => {
  const real = (id: string, name: string): AgentView => ({ ...cursor({ status: 'idle' }), id: id as never, displayName: name });

  it('cards, then Permissions, then the footnote; no usage, no top Overview link, no separate roles section', async () => {
    render(<Settings agents={[real('cursor-cli', 'Cursor'), real('claude-code', 'Claude Code')]} projects={[]} onChange={() => {}} section="agents" />);
    expect(screen.queryByTestId('settings-open-overview')).toBeNull();
    expect(screen.queryByTestId('agent-roles')).toBeNull();
    expect(screen.queryByText('Roles in the Labeo chat')).toBeNull();
    expect(screen.queryByTestId('usage-cursor-cli')).toBeNull();
    expect(api.calls.some((c) => c.channel === 'usage:summary')).toBe(false);
    const order = ['agent-cursor-cli', 'agent-claude-code', 'agent-permissions', 'agents-footnote'].map((id) => screen.getByTestId(id));
    for (let i = 1; i < order.length; i++) expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('agents-footnote').textContent).toBe('Labeo never sees your account credentials.');
    expect(document.body.textContent?.match(/Labeo never sees your account credentials/g)).toHaveLength(1);
    expect((await screen.findByTestId('agent-mention-claude-code')).textContent).toBe('@claude');
  });

  it('"View usage" in a card menu switches the Settings menu to Overview', async () => {
    const zero = { tokens: 0, inputTokens: 0, outputTokens: 0, cacheTokens: 0, costUsd: null, runs: 0 };
    api.respond('usage:summary', {
      empty: true, totals: zero, previous: null, events: { rows: [], total: 0, page: 1, pageSize: 10 }, chats: [], projects: [],
      series: [{ date: '2026-11-25', byAgent: {} }], days: [{ date: '2026-11-25', tokens: 0, runs: 0, costUsd: null }],
      stats: { mostActiveDay: null, longestStreak: 0, currentStreak: 0 },
    } as never);
    render(<Settings agents={[real('cursor-cli', 'Cursor')]} projects={[]} onChange={() => {}} section="agents" />);
    openMenu('cursor-cli');
    fireEvent.click(screen.getByTestId('menu-view-usage-cursor-cli'));
    expect(screen.getByTestId('settings-nav-overview').getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByTestId('usage-heatmap')).toBeTruthy();
  });

  it('Edit mode: the one place to see and change the default for new chats (Ask before edits / Auto-edit)', () => {
    const changes: unknown[] = [];
    const prefs = { theme: 'dark' as const, groupByProject: false, sidebarWidth: 288, sidebarCollapsed: false, closedSections: [], lastProjectId: null, defaultEditMode: 'auto-edit' as const };
    render(<Settings agents={[real('cursor-cli', 'Cursor')]} projects={[]} onChange={() => {}} prefs={prefs} setPrefs={(p) => changes.push(p)} section="agents" />);
    const group = screen.getByTestId('agent-permissions');
    expect(group.textContent).toContain('Edit mode');
    expect(screen.getByTestId('default-mode-auto-edit').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('default-mode-ask').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('default-mode-ask').classList.contains('ui-btn')).toBe(true);
    fireEvent.click(screen.getByTestId('default-mode-ask'));
    expect(changes).toEqual([{ defaultEditMode: 'ask' }]);
  });
});

describe('settings: role in Labeo chat (inside the agent card)', () => {
  it('one line with Edit; edit shows a 3-row textarea; Cancel discards, Save sends', async () => {
    const sent: unknown[] = [];
    api.respond('labeo:set-role', (r) => { sent.push(r); return true; });
    render(<Settings agents={[cursor({ status: 'idle' })]} projects={[]} onChange={() => {}} section="agents" />);
    const row = await screen.findByTestId('agent-role-cursor');
    expect(row.textContent).toContain('Role in Labeo chat');
    expect(screen.getByTestId('agent-role-display').textContent).toBe('Default role for Cursor');
    expect(screen.queryByTestId('agent-role-text')).toBeNull();
    expect(screen.queryByTestId('agent-role-reset')).toBeNull();
    fireEvent.click(screen.getByTestId('agent-role-edit'));
    const box = screen.getByTestId('agent-role-text') as HTMLTextAreaElement;
    expect(box.getAttribute('rows')).toBe('3');
    fireEvent.change(box, { target: { value: 'Throwaway' } });
    fireEvent.click(screen.getByTestId('agent-role-cancel'));
    expect(screen.queryByTestId('agent-role-text')).toBeNull();
    expect(screen.getByTestId('agent-role-display').textContent).toBe('Default role for Cursor');
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByTestId('agent-role-edit'));
    fireEvent.change(screen.getByTestId('agent-role-text'), { target: { value: 'Front-end work' } });
    fireEvent.click(screen.getByTestId('agent-role-save'));
    await waitFor(() => expect(sent).toEqual([{ agentId: 'cursor', role: 'Front-end work' }]));
    await waitFor(() => expect(screen.queryByTestId('agent-role-text')).toBeNull());
  });

  it('"Reset to default" appears only in the edit state of a custom role', async () => {
    const sent: unknown[] = [];
    api.respond('labeo:set-role', (r) => { sent.push(r); return true; });
    const claude = { ...cursor({ status: 'idle' }), id: 'claude-code' as never, displayName: 'Claude Code', mark: 'claude' } as AgentView;
    render(<Settings agents={[claude]} projects={[]} onChange={() => {}} section="agents" />);
    await screen.findByTestId('agent-role-claude-code');
    expect(screen.queryByTestId('agent-role-reset')).toBeNull();
    fireEvent.click(screen.getByTestId('agent-role-edit'));
    fireEvent.click(screen.getByTestId('agent-role-reset'));
    await waitFor(() => expect(sent).toEqual([{ agentId: 'claude-code', role: null }]));
  });
});

describe('settings: Claude Code account (official CLI login)', () => {
  const claude: AgentView = {
    id: 'claude-code' as never, displayName: 'Claude Code', mark: 'claude', availability: { status: 'ready', version: '2.1.0' } as never, models: [{ id: null, label: 'Default' }],
    auth: { mode: 'subscription-login', hasPastedKey: false, offersSignIn: false, offersAccount: true, offersAccountSession: true, cliSignedIn: true, signIn: { status: 'idle' }, subscriptionAllowed: false, subscriptionLoginCommand: null },
  };

  it('signed in: one "Connected" status, "CLI login · Max", no email, and one Sign out button that calls main', async () => {
    api.respond('agents:accounts', [{ agentId: 'claude-code' as never, account: { kind: 'signed-in', identifier: 'someone@example.com', plan: 'Max' } }]);
    api.respond('agents:account-sign-out', true);
    render(<Settings agents={[claude]} projects={[]} onChange={() => {}} section="agents" />);
    await waitFor(() => expect(screen.getByTestId('signin-line-claude-code').textContent).toBe('CLI login · Max'));
    expect(onlyStatus('claude-code')).toBe('connected');
    expect(screen.getByTestId('agent-claude-code').textContent).toContain('v2.1.0');
    expect(document.body.innerHTML).not.toContain('someone@example.com');
    expect(screen.getByTestId('signin-claude-code').querySelectorAll('button')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('sign-out'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'agents:account-sign-out')?.req).toEqual({ agentId: 'claude-code' }));
  });

  it('signed out: one "Not connected" status, plain text to run the login command in a terminal; no in-app sign-in button', async () => {
    api.respond('agents:accounts', [{ agentId: 'claude-code' as never, account: { kind: 'signed-out' } }]);
    render(<Settings agents={[claude]} projects={[]} onChange={() => {}} section="agents" />);
    await waitFor(() => expect(screen.getByTestId('signin-line-claude-code').textContent).toContain('claude auth login'));
    expect(screen.getByTestId('signin-line-claude-code').textContent).toContain('terminal');
    expect(onlyStatus('claude-code')).toBe('not-connected');
    expect(screen.queryByTestId('sign-in')).toBeNull();
    expect(screen.queryByTestId('sign-out')).toBeNull();
    const menu = openMenu('claude-code');
    expect(menu.textContent).toContain('Use an API key');
    expect(menu.textContent).toContain('View usage');
  });
});

describe('settings: appearance, projects, keyboard (Rev 16)', () => {
  it('theme and group by project go to the preferences; projects and the shortcut list are here', () => {
    const changes: unknown[] = [];
    const prefs = { theme: 'dark' as const, groupByProject: false, sidebarWidth: 288, sidebarCollapsed: false, closedSections: [], lastProjectId: null };
    render(<Settings agents={[]} projects={[{ id: 'p1', name: 'shop', repoRoot: 'D:\\shop', folderGrants: [] } as never]} onChange={() => {}} prefs={prefs} setPrefs={(p) => changes.push(p)} section="general" />);
    expect(screen.getByTestId('theme-dark').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByTestId('theme-light'));
    fireEvent.click(screen.getByTestId('pref-group-by-project'));
    expect(changes).toEqual([{ theme: 'light' }, { groupByProject: true }]);
    fireEvent.click(screen.getByTestId('settings-nav-projects'));
    expect(screen.getByTestId('project-card').textContent).toContain('D:\\shop');
    expect(screen.getByTestId('project-path')).toBeTruthy();
    fireEvent.click(screen.getByTestId('settings-nav-keyboard'));
    expect(screen.getByTestId('shortcuts').textContent).toContain('Ctrl+J');
  });
});

describe('settings: browser privacy', () => {
  it('"Clear browsing data" clears the browser partition and the remembered pages, then confirms', async () => {
    localStorage.setItem('labeo.browser.url.t1', 'https://ex.com/');
    localStorage.setItem('labeo.other', 'kept');
    render(<Settings agents={[]} projects={[]} onChange={() => {}} />);
    fireEvent.click(await screen.findByTestId('settings-clear-browsing-data'));
    expect(api.browserCommands.at(-1)).toEqual({ kind: 'clear-data' });
    expect(localStorage.getItem('labeo.browser.url.t1')).toBeNull();
    expect(localStorage.getItem('labeo.other')).toBe('kept');
    act(() => api.pushBrowserCleared(true));
    expect(screen.getByTestId('browser-cleared').textContent).toBe('Browsing data cleared');
  });
});

describe('settings: Overview section', () => {
  it('Overview is the first menu item, opens by default, and search finds it', async () => {
    const zero = { tokens: 0, inputTokens: 0, outputTokens: 0, cacheTokens: 0, costUsd: null, runs: 0 };
    api.respond('usage:summary', {
      empty: true, totals: zero, previous: null, events: { rows: [], total: 0, page: 1, pageSize: 10 }, chats: [], projects: [],
      series: [{ date: '2026-11-25', byAgent: {} }], days: [{ date: '2026-11-25', tokens: 0, runs: 0, costUsd: null }],
      stats: { mostActiveDay: null, longestStreak: 0, currentStreak: 0 },
    } as never);
    rememberSettingsSection('overview');
    render(<Settings agents={[]} projects={[]} onChange={() => {}} />);
    const items = screen.getByTestId('settings-nav').querySelectorAll('[data-section]');
    expect([...items].map((e) => e.getAttribute('data-section'))).toEqual(['overview', 'general', 'agents', 'integrations', 'projects', 'keyboard', 'about']);
    expect(screen.getByTestId('settings-nav-overview').getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByTestId('overview')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Overview');
    fireEvent.change(screen.getByTestId('settings-search'), { target: { value: 'overview' } });
    expect(screen.getByTestId('settings-nav-overview')).toBeTruthy();
  });

});
