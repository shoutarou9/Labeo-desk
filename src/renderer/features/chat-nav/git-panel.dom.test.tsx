// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installFakeApi } from '../../fake-api.test-util';
import { AiRail } from './AiRail';
import { buildGraph } from './GitPanel';
import type { GitCommit, GitOverview } from '../../../shared/git-overview';

const rail = {
  folders: [{ id: 'p1', name: 'shop' }],
  tree: [],
  activeFolderId: 'p1' as string | null,
  currentChatId: null,
  now: 0,
  onOpenFolder: () => {},
  onPickFolder: () => {},
  onCloseFolder: () => {},
  onOpenChat: () => {},
  onDeleteChat: () => {},
  onNewChat: () => {},
  onHome: () => {},
  onSettings: () => {},
};

const repo = (over: Partial<Extract<GitOverview, { kind: 'repo' }>> = {}): GitOverview => ({
  kind: 'repo', branch: 'main', branches: ['main'], upstream: null, ahead: 0, behind: 0, changes: [], commits: [], ...over,
});

afterEach(() => { cleanup(); localStorage.clear(); });

describe('buildGraph', () => {
  it('forks a lane for a second parent and folds branches that share a parent back into one lane', () => {
    const commits: GitCommit[] = [
      { hash: 'c3', parents: ['c2', 'c1'], subject: 'merge', labels: ['HEAD', 'main'] },
      { hash: 'c2', parents: ['c0'], subject: 'side', labels: [] },
      { hash: 'c1', parents: ['c0'], subject: 'other', labels: [] },
      { hash: 'c0', parents: [], subject: 'root', labels: [] },
    ];
    const rows = buildGraph(commits);
    expect(rows.map((r) => r.column)).toEqual([0, 0, 1, 0]);
    expect(rows[0]?.merges).toEqual([1]);
    // c0 is waited for by lanes 0 and 1: lane 1 converges into it, and nothing dangles after the root.
    expect(rows[3]?.converging).toEqual([1]);
    expect(rows[3]?.next).toEqual([]);
  });
});

describe('GitPanel in AiRail', () => {
  beforeEach(() => {
    localStorage.setItem('labeo.onboarding.done', '1');
  });

  it('hides when unavailable; for a repo shows a closed panel with Changes / Graph view buttons', async () => {
    const api = installFakeApi();
    api.respond('git:overview', { kind: 'unavailable' });
    render(<AiRail {...rail} />);
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'git:overview')).toBe(true));
    expect(screen.queryByTestId('ai-git-panel')).toBeNull();

    cleanup();
    const api2 = installFakeApi();
    api2.respond('git:overview', repo({
      branch: 'feat/x', branches: ['feat/x', 'main'], upstream: 'origin/feat/x', ahead: 1, behind: 2,
      changes: [{ path: 'src/a.ts', status: 'M', staged: false }],
      commits: [
        { hash: 'abc', parents: ['def'], subject: 'hello', labels: ['HEAD', 'feat/x'] },
        { hash: 'def', parents: [], subject: 'root', labels: ['main', 'origin/main'] },
      ],
    }));
    render(<AiRail {...rail} />);
    expect(await screen.findByTestId('ai-git-panel')).toBeTruthy();
    expect(screen.getByTestId('ai-git-branch').textContent).toBe('feat/x');
    expect(screen.getByTestId('ai-git-ahead').textContent).toBe('↑1');
    expect(screen.getByTestId('ai-git-behind').textContent).toBe('↓2');
    expect(screen.getByTestId('ai-git-count').textContent).toBe('1');
    expect(screen.getByTestId('ai-git-toggle').getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('ai-git-body').hasAttribute('inert')).toBe(true);

    fireEvent.click(screen.getByTestId('ai-git-toggle'));
    expect(screen.getByTestId('ai-git-toggle').getAttribute('aria-expanded')).toBe('true');
    // Graph is the first view shown; only one view's content is in the DOM at a time.
    expect(screen.getByTestId('ai-git-view-graph').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('ai-git-change')).toBeNull();
    const commits = screen.getAllByTestId('ai-git-commit');
    expect(commits[0]?.textContent).toContain('hello');
    expect(commits[0]?.classList.contains('is-head')).toBe(true);
    expect(commits[1]?.classList.contains('is-head')).toBe(false);
    expect(commits[0]?.querySelector('.ai-git-badge.is-current')?.textContent).toBe('feat/x');
    expect(commits[0]?.querySelectorAll('circle').length).toBe(2); // HEAD: ring + dot
    const remote = commits[1]?.querySelector('[data-testid="ai-git-remote"]');
    expect(remote?.textContent).toBe(''); // icon only, the name is in the tooltip
    expect(remote?.getAttribute('title')).toContain('origin/main');

    fireEvent.click(screen.getByTestId('ai-git-view-changes'));
    expect(screen.getByTestId('ai-git-view-changes').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('ai-git-commit')).toBeNull();
    const change = screen.getByTestId('ai-git-change');
    expect(change.querySelector('.ai-git-file')?.textContent).toBe('a.ts');
    expect(change.querySelector('.ai-git-dir')?.textContent).toBe('src');
    const ftype = change.querySelector<HTMLElement>('[data-testid="ai-git-ftype"]');
    expect(ftype?.querySelector('svg')).not.toBeNull();
    expect(ftype?.style.color).not.toBe('');
    expect(change.querySelector('.ai-git-status')?.textContent).toBe('M');
  });

  it('keeps the change count in the header and opens the panel from a view button', async () => {
    const api = installFakeApi();
    api.respond('git:overview', repo({ changes: [{ path: 'a', status: '?', staged: false }, { path: 'b', status: 'A', staged: true }] }));
    render(<AiRail {...rail} />);
    expect((await screen.findByTestId('ai-git-count')).textContent).toBe('2');
    fireEvent.click(screen.getByTestId('ai-git-view-changes'));
    expect(screen.getByTestId('ai-git-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByTestId('ai-git-change').length).toBe(2);
    expect(screen.getByTestId('ai-git-count').textContent).toBe('2');
  });
  it('refetches on refresh and when the active folder changes', async () => {
    const api = installFakeApi();
    api.respond('git:overview', (req) => repo({ branch: req.projectId === 'p1' ? 'main' : 'other' }));
    const view = render(<AiRail {...rail} />);
    expect(await screen.findByTestId('ai-git-branch')).toHaveProperty('textContent', 'main');
    const before = api.calls.filter((c) => c.channel === 'git:overview').length;
    fireEvent.click(screen.getByTestId('ai-git-refresh'));
    await waitFor(() => expect(api.calls.filter((c) => c.channel === 'git:overview').length).toBeGreaterThan(before));

    view.rerender(<AiRail {...rail} activeFolderId="p2" folders={[{ id: 'p1', name: 'shop' }, { id: 'p2', name: 'lib' }]} />);
    await waitFor(() => expect(screen.getByTestId('ai-git-branch').textContent).toBe('other'));
  });

  it('opens the branch popover, closes it on Escape and outside click, and switches branch', async () => {
    const api = installFakeApi();
    api.respond('git:overview', repo({ branches: ['dev', 'main'] }));
    api.respond('git:checkout', (req) => ({ ok: true, overview: repo({ branch: req.branch, branches: ['dev', 'main'] }) }));
    render(<AiRail {...rail} />);
    const btn = await screen.findByTestId('ai-git-branch-btn');

    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('ai-git-picker')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('ai-git-picker')).toBeNull();

    fireEvent.click(btn);
    fireEvent.mouseDown(screen.getByTestId('nav-settings'));
    expect(screen.queryByTestId('ai-git-picker')).toBeNull();

    fireEvent.click(btn);
    const items = screen.getAllByTestId('ai-git-branch-item');
    expect(items.map((b) => b.textContent)).toEqual(['dev', 'main']);
    fireEvent.click(items[0]!);
    await waitFor(() => expect(screen.getByTestId('ai-git-branch').textContent).toBe('dev'));
    expect(api.calls.find((c) => c.channel === 'git:checkout')?.req).toEqual({ projectId: 'p1', branch: 'dev' });
    expect(screen.queryByTestId('ai-git-picker')).toBeNull();
  });

  it('creates a branch from the "New branch" row; Escape in the input only cancels the input', async () => {
    const api = installFakeApi();
    api.respond('git:overview', repo());
    api.respond('git:create-branch', (req) => ({ ok: true, overview: repo({ branch: req.branch, branches: ['main', req.branch] }) }));
    render(<AiRail {...rail} />);
    fireEvent.click(await screen.findByTestId('ai-git-branch-btn'));
    expect(screen.queryByTestId('ai-git-new-input')).toBeNull();

    fireEvent.click(screen.getByTestId('ai-git-new-branch'));
    fireEvent.keyDown(screen.getByTestId('ai-git-new-input'), { key: 'Escape' });
    expect(screen.queryByTestId('ai-git-new-input')).toBeNull();
    expect(screen.getByTestId('ai-git-picker')).toBeTruthy();

    fireEvent.click(screen.getByTestId('ai-git-new-branch'));
    const input = screen.getByTestId('ai-git-new-input');
    fireEvent.change(input, { target: { value: ' feat/y ' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(screen.getByTestId('ai-git-branch').textContent).toBe('feat/y'));
    expect(api.calls.find((c) => c.channel === 'git:create-branch')?.req).toEqual({ projectId: 'p1', branch: 'feat/y' });
    expect(screen.queryByTestId('ai-git-picker')).toBeNull();
  });

  it('runs fetch / pull / push, shows a dismissible error on failure', async () => {
    const api = installFakeApi();
    api.respond('git:overview', repo());
    api.respond('git:fetch', { ok: true, overview: repo({ behind: 3 }) });
    api.respond('git:push', { ok: false, error: 'no upstream configured' });
    render(<AiRail {...rail} />);
    fireEvent.click(await screen.findByTestId('ai-git-fetch'));
    expect(await screen.findByTestId('ai-git-behind')).toHaveProperty('textContent', '↓3');

    fireEvent.click(screen.getByTestId('ai-git-push'));
    expect((await screen.findByTestId('ai-git-error')).textContent).toContain('no upstream configured');
    expect(screen.getByTestId('ai-git-pull').hasAttribute('disabled')).toBe(false);
    fireEvent.click(screen.getByTestId('ai-git-error-close'));
    expect(screen.queryByTestId('ai-git-error')).toBeNull();
  });
});
