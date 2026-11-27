// @vitest-environment happy-dom
// The browser panel beside a chat: toggle (button and Ctrl+Shift+B), web-view bounds, URL loading, per-chat last URL,
// and "quote to chat" into the composer (format, empty selection toast).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TaskDetail } from '../../../core/types/task-view';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { App } from '../../App';

let api: FakeApi;
beforeEach(() => { localStorage.clear(); api = installFakeApi(); });
afterEach(async () => {
  // Leave the panel closed for the next test (its open state carries across chats).
  if (screen.queryByTestId('browser-panel')) fireEvent.click(screen.getByTestId('browser-toggle'));
  cleanup();
});

const T1 = '2026-11-24T10:00:00.000Z';
function chat(): TaskDetail {
  const summary = { id: 't1', title: 'Add a flag', projectId: 'p1', projectName: 'shop', agentId: 'a1', agentName: 'Claude Code', agentMark: 'claude', status: 'review', group: 'waiting', lastActivityAt: T1, createdAt: T1, unread: false, needsYou: false, pinned: false, snoozedUntil: null, settledAt: null };
  return {
    summary,
    task: { id: 't1', projectId: 'p1', title: 'Add a flag', instruction: 'Add a flag.', agentId: 'a1', state: { status: 'review', since: T1, workspaceId: 'w1' }, runIds: ['r1'] },
    runs: [{ id: 'r1', sequence: 1, purpose: 'first', status: 'succeeded', since: T1, usage: null, failure: null }],
    decisions: [], workspace: { path: 'C:\\shop', branch: null, baseBranch: 'main', released: false }, liveRunId: null, gitBranch: null,
    controls: { start: false, stop: false, cancel: true, retry: false, followUp: true, openFolder: true },
  } as unknown as TaskDetail;
}

async function openChat() {
  const d = chat();
  api.respond('projects:list', [{ id: 'p1', name: 'shop', repoRoot: 'C:\\shop', folderGrants: [] } as never]);
  api.respond('agents:list', []);
  api.respond('tasks:list', () => [d.summary]);
  api.respond('tasks:get', () => d);
  api.respond('tasks:activity', []);
  api.respond('ui:prefs', { theme: 'dark', groupByProject: false, sidebarWidth: 300, sidebarCollapsed: false, closedSections: [], lastProjectId: 'p1' });
  api.respond('notifications:counts', { unread: 0, unreadByTask: {}, tasksNeedingYou: 0 });
  render(<App />);
  await screen.findByTestId('chat-draft');
  act(() => api.pushNavigate({ taskId: 't1', focus: null } as never));
  await screen.findByTestId('task-detail');
}
const bounds = () => api.browserCommands.filter((c) => c.kind === 'bounds');

describe('browser panel', () => {
  it('opens from the chat header and Ctrl+Shift+B, places the web view over its area, and hides it on close', async () => {
    await openChat();
    expect(screen.queryByTestId('browser-panel')).toBeNull();
    fireEvent.click(screen.getByTestId('browser-toggle'));
    expect(screen.getByTestId('browser-panel')).toBeTruthy();
    expect(screen.getByTestId('browser-toggle').getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByTestId('browser-panel') as HTMLElement).style.width).toBe('45%');
    expect(bounds().at(-1)).toMatchObject({ kind: 'bounds', bounds: { x: expect.any(Number), y: expect.any(Number), width: expect.any(Number), height: expect.any(Number) } });
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(bounds().length).toBeGreaterThanOrEqual(2);
    fireEvent.keyDown(window, { key: 'B', ctrlKey: true, shiftKey: true });
    expect(screen.queryByTestId('browser-panel')).toBeNull();
    expect(bounds().at(-1)).toEqual({ kind: 'bounds', bounds: null });
    act(() => api.pushBrowserToggle()); // Ctrl+Shift+B pressed inside the page
    expect(screen.getByTestId('browser-panel')).toBeTruthy();
  });

  it('loads what is typed in the URL field and remembers the last URL for this chat', async () => {
    await openChat();
    fireEvent.click(screen.getByTestId('browser-toggle'));
    expect(api.browserCommands).toContainEqual({ kind: 'load', input: '' });
    const field = screen.getByTestId('browser-url') as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'example.com/paper.pdf' } });
    fireEvent.submit(field.form!);
    expect(api.browserCommands.at(-1)).toEqual({ kind: 'load', input: 'example.com/paper.pdf' });
    act(() => api.pushBrowserState({ url: 'https://example.com/paper.pdf', title: 'paper.pdf', canGoBack: true, canGoForward: false }));
    expect(field.value).toBe('https://example.com/paper.pdf');
    expect((screen.getByTestId('browser-back') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('browser-forward') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('browser-toggle'));
    api.browserCommands.length = 0;
    fireEvent.click(screen.getByTestId('browser-toggle'));
    expect(api.browserCommands).toContainEqual({ kind: 'load', input: 'https://example.com/paper.pdf' });
  });

  it('inserts a quote into the composer above the question; Ctrl+Shift+Q asks main for the selection', async () => {
    await openChat();
    fireEvent.click(screen.getByTestId('browser-toggle'));
    const box = screen.getByTestId('follow-up-text') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Context first.' } });
    fireEvent.keyDown(window, { key: 'Q', ctrlKey: true, shiftKey: true });
    expect(api.browserCommands.at(-1)).toEqual({ kind: 'quote' });
    act(() => api.pushBrowserQuote({ text: 'Selected words', title: 'A page', url: 'https://ex.com/a' }));
    await waitFor(() => expect(box.value).toBe('Context first.\n\n> Selected words\n\n<sub>Source: [A page](https://ex.com/a)</sub>\n\n'));
    fireEvent.change(box, { target: { value: `${box.value}Why?` } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'tasks:follow-up')?.req).toEqual({ taskId: 't1', message: 'Context first.\n\n> Selected words\n\n<sub>Source: [A page](https://ex.com/a)</sub>\n\nWhy?' }));
  });

  it('truncates a long quote, and shows a quiet toast when the selection is empty', async () => {
    await openChat();
    const box = screen.getByTestId('follow-up-text') as HTMLTextAreaElement;
    act(() => api.pushBrowserQuote({ text: 'x'.repeat(4100), title: 'T', url: 'https://ex.com/' }));
    await waitFor(() => expect(box.value).toContain('(truncated: 100 more characters)'));
    act(() => api.pushBrowserQuote({ text: '  ', title: 'T', url: 'https://ex.com/' }));
    expect(screen.getByTestId('toast').textContent).toBe('Couldn’t read the selected text');
    expect(box.value).not.toContain('>  \n');
  });
});

describe('browser panel security', () => {
  const state = (o: Record<string, unknown>) => act(() => api.pushBrowserState({ url: 'https://ex.com/', title: 'Ex', canGoBack: false, canGoForward: false, ...o } as never));

  it('shows a lock for https, a warning for http, and an info mark for localhost', async () => {
    await openChat();
    fireEvent.click(screen.getByTestId('browser-toggle'));
    state({ url: 'https://ex.com/', security: 'secure' });
    expect(screen.getByTestId('browser-security').getAttribute('data-security')).toBe('secure');
    expect(screen.getByTestId('browser-security').getAttribute('aria-label')).toBe('Secure connection (https)');
    state({ url: 'http://ex.com/', security: 'insecure' });
    expect(screen.getByTestId('browser-security').getAttribute('aria-label')).toBe('Not secure (http)');
    state({ url: 'http://localhost:3000/', security: 'local' });
    expect(screen.getByTestId('browser-security').getAttribute('data-security')).toBe('local');
  });

  it('asks before typing on an http page, and "Type anyway" tells main', async () => {
    await openChat();
    fireEvent.click(screen.getByTestId('browser-toggle'));
    state({ url: 'http://ex.com/', security: 'insecure', insecureTyping: true });
    expect(screen.getByTestId('browser-insecure-typing').textContent).toContain('isn’t secure');
    fireEvent.click(screen.getByTestId('browser-type-anyway'));
    expect(api.browserCommands.at(-1)).toEqual({ kind: 'allow-insecure-input' });
    state({ url: 'http://ex.com/', security: 'insecure', insecureTyping: false });
    expect(screen.queryByTestId('browser-insecure-typing')).toBeNull();
  });

  it('"Share this page with the agent" toggles the share for the page shown', async () => {
    await openChat();
    fireEvent.click(screen.getByTestId('browser-toggle'));
    const share = () => screen.getByTestId('browser-share') as HTMLButtonElement;
    state({ url: 'about:blank', security: 'none' });
    expect(share().disabled).toBe(true);
    state({ url: 'https://ex.com/', shared: false });
    expect(share().getAttribute('aria-label')).toBe('Share this page with the agent');
    fireEvent.click(share());
    expect(api.browserCommands.at(-1)).toEqual({ kind: 'share' });
    state({ url: 'https://ex.com/', shared: true });
    expect(share().getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(share());
    expect(api.browserCommands.at(-1)).toEqual({ kind: 'unshare' });
  });

  it('explains a blocked quote and inserts nothing', async () => {
    await openChat();
    const box = screen.getByTestId('follow-up-text') as HTMLTextAreaElement;
    act(() => api.pushBrowserQuote({ text: '', title: '', url: '', blocked: 'not-shared' }));
    expect(screen.getByTestId('toast').textContent).toBe('Click “Share this page with the agent” first');
    act(() => api.pushBrowserQuote({ text: '', title: '', url: '', blocked: 'password' }));
    expect(screen.getByTestId('toast').textContent).toBe('Nothing shared: a password field has focus');
    expect(box.value).toBe('');
  });

  it('remembers pages without query strings, and "Clear browsing data" in the panel menu forgets them and clears the partition', async () => {
    await openChat();
    fireEvent.click(screen.getByTestId('browser-toggle'));
    state({ url: 'https://ex.com/cb?code=s3cret#t' });
    expect(localStorage.getItem('labeo.browser.url.t1')).toBe('https://ex.com/cb');
    fireEvent.click(screen.getByTestId('browser-menu'));
    fireEvent.click(screen.getByTestId('browser-clear-data'));
    expect(api.browserCommands.at(-1)).toEqual({ kind: 'clear-data' });
    expect(localStorage.getItem('labeo.browser.url.t1')).toBeNull();
    act(() => api.pushBrowserCleared(true));
    expect(screen.getByTestId('toast').textContent).toBe('Browsing data cleared');
  });
});
