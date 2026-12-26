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
  kind: 'repo', branch: 'main', branches: ['main'], upstream: null, ahead: 0, behind: 0, changes: [], commits: [], githubRepo: null, defaultBranch: 'main', ...over,
});

async function openGit() {
  fireEvent.click(await screen.findByTestId('ai-git-toggle'));
  // Opening reloads; tools stay disabled until that finishes.
  await waitFor(() => expect(screen.getByTestId('ai-git-refresh').hasAttribute('disabled')).toBe(false));
}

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
    expect(screen.getByTestId('ai-git-count').textContent).toBe('1');
    expect(screen.getByTestId('ai-git-toggle').getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('ai-git-body')).toBeNull();
    expect(screen.queryByTestId('ai-git-branch')).toBeNull();

    fireEvent.click(screen.getByTestId('ai-git-toggle'));
    expect(screen.getByTestId('ai-git-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('ai-git-branch').textContent).toBe('feat/x');
    expect(screen.getByTestId('ai-git-ahead').textContent).toBe('↑1');
    expect(screen.getByTestId('ai-git-behind').textContent).toBe('↓2');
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
    await openGit();
    fireEvent.click(screen.getByTestId('ai-git-view-changes'));
    expect(screen.getByTestId('ai-git-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByTestId('ai-git-change').length).toBe(2);
    expect(screen.getByTestId('ai-git-count').textContent).toBe('2');
  });
  it('refetches on refresh and when the active folder changes', async () => {
    const api = installFakeApi();
    api.respond('git:overview', (req) => repo({ branch: req.projectId === 'p1' ? 'main' : 'other' }));
    const view = render(<AiRail {...rail} />);
    await openGit();
    expect(screen.getByTestId('ai-git-branch')).toHaveProperty('textContent', 'main');
    const before = api.calls.filter((c) => c.channel === 'git:overview').length;
    fireEvent.click(screen.getByTestId('ai-git-refresh'));
    await waitFor(() => expect(api.calls.filter((c) => c.channel === 'git:overview').length).toBeGreaterThan(before));

    view.rerender(<AiRail {...rail} activeFolderId="p2" folders={[{ id: 'p1', name: 'shop' }, { id: 'p2', name: 'lib' }]} />);
    await waitFor(() => expect(screen.getByTestId('ai-git-toggle').getAttribute('title')).toContain('other'));
    await openGit();
    expect(screen.getByTestId('ai-git-branch').textContent).toBe('other');
  });

  it('opens the branch popover, closes it on Escape and outside click, and switches branch', async () => {
    const api = installFakeApi();
    api.respond('git:overview', repo({ branches: ['dev', 'main'] }));
    api.respond('git:checkout', (req) => ({ ok: true, overview: repo({ branch: req.branch, branches: ['dev', 'main'] }) }));
    render(<AiRail {...rail} />);
    await openGit();
    const btn = screen.getByTestId('ai-git-branch-btn');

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
    await openGit();
    fireEvent.click(screen.getByTestId('ai-git-branch-btn'));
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
    await openGit();
    fireEvent.click(screen.getByTestId('ai-git-fetch'));
    expect(await screen.findByTestId('ai-git-behind')).toHaveProperty('textContent', '↓3');

    fireEvent.click(screen.getByTestId('ai-git-push'));
    expect((await screen.findByTestId('ai-git-error')).textContent).toContain('no upstream configured');
    expect(screen.getByTestId('ai-git-pull').hasAttribute('disabled')).toBe(false);
    fireEvent.click(screen.getByTestId('ai-git-error-close'));
    expect(screen.queryByTestId('ai-git-error')).toBeNull();
  });

  it('shows the commit box only in Changes with changes; commits on click and Ctrl+Enter, shows errors', async () => {
    const api = installFakeApi();
    const changes = [{ path: 'a.ts', status: 'M' as const, staged: false }];
    api.respond('git:overview', repo({ changes }));
    api.respond('git:commit', (req) => (req.message === 'bad' ? { ok: false, error: 'nothing to commit' } : { ok: true, overview: repo({ changes }) }));
    render(<AiRail {...rail} />);
    await screen.findByTestId('ai-git-panel');
    fireEvent.click(screen.getByTestId('ai-git-toggle'));
    expect(screen.queryByTestId('ai-git-commit-form')).toBeNull(); // Graph view
    fireEvent.click(screen.getByTestId('ai-git-view-changes'));

    const input = screen.getByLabelText<HTMLInputElement>('Commit message');
    expect(input.getAttribute('placeholder')).toBe('Commit message');
    const btn = screen.getByRole('button', { name: 'Commit (Ctrl+Enter)' });
    expect(btn.getAttribute('title')).toBe('Commit (Ctrl+Enter)');
    expect(btn.hasAttribute('disabled')).toBe(true);

    fireEvent.change(input, { target: { value: 'bad' } });
    await waitFor(() => expect(btn.hasAttribute('disabled')).toBe(false));
    fireEvent.keyDown(input, { key: 'Enter' }); // a bare Enter does not commit
    expect(api.calls.some((c) => c.channel === 'git:commit')).toBe(false);
    fireEvent.click(btn);
    expect((await screen.findByTestId('ai-git-error')).textContent).toContain('nothing to commit');
    expect(input.value).toBe('bad');

    const before = api.calls.filter((c) => c.channel === 'git:overview').length;
    fireEvent.change(input, { target: { value: ' fix: thing ' } });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(input.value).toBe(''));
    await waitFor(() => expect(api.calls.filter((c) => c.channel === 'git:overview').length).toBeGreaterThan(before));
    expect(api.calls.filter((c) => c.channel === 'git:commit').at(-1)?.req).toEqual({ projectId: 'p1', message: 'fix: thing' });
    expect(screen.queryByTestId('ai-git-error')).toBeNull();
  });

  it('opens the PR popover, keeps it exclusive with the branch picker, and creates a PR after pushing', async () => {
    const api = installFakeApi();
    const feature = repo({
      branch: 'feat/x', branches: ['feat/x', 'main'], githubRepo: { owner: 'acme', repo: 'shop' }, defaultBranch: 'main',
      commits: [{ hash: 'abc', parents: [], subject: 'hello', labels: ['HEAD', 'feat/x'] }],
    });
    api.respond('git:overview', feature);
    api.respond('git:push', { ok: true, overview: repo({
      branch: 'feat/x', branches: ['feat/x', 'main'], githubRepo: { owner: 'acme', repo: 'shop' }, defaultBranch: 'main',
      commits: [{ hash: 'abc', parents: [], subject: 'hello', labels: ['HEAD', 'feat/x'] }],
      upstream: 'origin/feat/x', ahead: 0,
    }) });
    api.respond('github:create-pull-request', { number: 12, title: 'hello', htmlUrl: 'https://github.com/acme/shop/pull/12', state: 'open' });
    render(<AiRail {...rail} />);
    await openGit();
    const prBtn = screen.getByTestId('ai-git-pr');
    expect(prBtn.hasAttribute('disabled')).toBe(false);

    fireEvent.click(prBtn);
    expect(screen.getByTestId('ai-git-pr-pop')).toBeTruthy();
    expect(screen.getByTestId('ai-git-pr-title')).toHaveProperty('value', 'hello');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('ai-git-pr-pop')).toBeNull();

    fireEvent.click(prBtn);
    fireEvent.click(screen.getByTestId('ai-git-branch-btn'));
    expect(screen.queryByTestId('ai-git-pr-pop')).toBeNull();
    expect(screen.getByTestId('ai-git-picker')).toBeTruthy();
    fireEvent.click(prBtn);
    expect(screen.queryByTestId('ai-git-picker')).toBeNull();
    expect(screen.getByTestId('ai-git-pr-pop')).toBeTruthy();

    fireEvent.change(screen.getByTestId('ai-git-pr-body'), { target: { value: 'please review' } });
    fireEvent.click(screen.getByTestId('ai-git-pr-draft'));
    fireEvent.click(screen.getByTestId('ai-git-pr-create'));
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'github:create-pull-request')).toBe(true));
    expect(api.calls.find((c) => c.channel === 'git:push')?.req).toEqual({ projectId: 'p1' });
    expect(api.calls.find((c) => c.channel === 'github:create-pull-request')?.req).toEqual({
      owner: 'acme', repo: 'shop', title: 'hello', head: 'feat/x', base: 'main', body: 'please review', draft: true,
    });
    const link = await screen.findByRole('link', { name: 'PR #12' });
    expect(link.getAttribute('href')).toBe('https://github.com/acme/shop/pull/12');
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('disables Create PR on the default branch and without a GitHub remote', async () => {
    const api = installFakeApi();
    api.respond('git:overview', repo({ githubRepo: { owner: 'acme', repo: 'shop' }, defaultBranch: 'main' }));
    render(<AiRail {...rail} />);
    await openGit();
    const onDefault = screen.getByTestId('ai-git-pr');
    expect(onDefault.hasAttribute('disabled')).toBe(true);
    expect(onDefault.getAttribute('title')).toBe('Already on the default branch');

    cleanup();
    const api2 = installFakeApi();
    api2.respond('git:overview', repo({ branch: 'feat/x', branches: ['feat/x', 'main'], githubRepo: null, defaultBranch: 'main' }));
    render(<AiRail {...rail} />);
    await openGit();
    const noRemote = screen.getByTestId('ai-git-pr');
    expect(noRemote.hasAttribute('disabled')).toBe(true);
    expect(noRemote.getAttribute('title')).toBe('No GitHub remote');
  });
});
