import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { gitCheckout, gitCommit, gitCreateBranch, gitFetch, gitOverview, gitPull, gitPush, parseDecorations, parseGitHubRemote, parsePorcelain } from './overview';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-git-overview-'));

describe('parsePorcelain', () => {
  it('maps index/worktree letters, staged flag, renames and untracked', () => {
    expect(parsePorcelain([
      ' M dirty.txt',
      'M  staged.txt',
      'MM both.txt',
      'A  added.txt',
      'D  gone.txt',
      '?? new.txt',
      'R  old.txt -> renamed.txt',
      'UU conflict.txt',
    ].join('\n'))).toEqual([
      { path: 'dirty.txt', status: 'M', staged: false },
      { path: 'staged.txt', status: 'M', staged: true },
      { path: 'both.txt', status: 'M', staged: true },
      { path: 'added.txt', status: 'A', staged: true },
      { path: 'gone.txt', status: 'D', staged: true },
      { path: 'new.txt', status: '?', staged: false },
      { path: 'renamed.txt', status: 'R', staged: true },
      { path: 'conflict.txt', status: 'U', staged: true },
    ]);
  });
});

describe('parseGitHubRemote', () => {
  it('reads owner/repo from HTTPS and SSH origin URLs and strips .git', () => {
    expect(parseGitHubRemote('https://github.com/acme/shop.git')).toEqual({ owner: 'acme', repo: 'shop' });
    expect(parseGitHubRemote('https://github.com/acme/shop')).toEqual({ owner: 'acme', repo: 'shop' });
    expect(parseGitHubRemote('http://github.com/acme/shop.git/')).toEqual({ owner: 'acme', repo: 'shop' });
    expect(parseGitHubRemote('git@github.com:acme/shop.git')).toEqual({ owner: 'acme', repo: 'shop' });
    expect(parseGitHubRemote('git@github.com:acme/shop')).toEqual({ owner: 'acme', repo: 'shop' });
    expect(parseGitHubRemote('ssh://git@github.com/acme/shop.git')).toEqual({ owner: 'acme', repo: 'shop' });
    expect(parseGitHubRemote('https://gitlab.com/acme/shop.git')).toBeNull();
    expect(parseGitHubRemote('D:\\repos\\shop.git')).toBeNull();
  });
});

describe('parseDecorations', () => {
  it('splits HEAD, branches and tags, and drops origin/HEAD', () => {
    expect(parseDecorations(' (HEAD -> main, origin/main, tag: v1.0)')).toEqual([
      'HEAD', 'main', 'origin/main', 'v1.0',
    ]);
    expect(parseDecorations('HEAD -> main, origin/main, origin/HEAD')).toEqual(['HEAD', 'main', 'origin/main']);
  });
});

describe('gitOverview', () => {
  it('returns unavailable for a plain folder and for a missing path', async () => {
    const plain = fs.mkdtempSync(path.join(tmp, 'plain-'));
    expect(await gitOverview(plain)).toEqual({ kind: 'unavailable' });
    expect(await gitOverview(null)).toEqual({ kind: 'unavailable' });
    expect(await gitOverview('')).toEqual({ kind: 'unavailable' });
  });

  it('reads branch, changes and recent commits from a real repo', async () => {
    const root = fs.mkdtempSync(path.join(tmp, 'repo-'));
    const g = (...a: string[]) => execFileSync('git', ['-C', root, ...a], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    g('init', '-q', '-b', 'main');
    g('config', 'user.name', 't');
    g('config', 'user.email', 't@example.invalid');
    g('config', 'core.autocrlf', 'false');
    fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
    g('add', 'a.txt');
    g('commit', '-q', '-m', 'first');
    fs.writeFileSync(path.join(root, 'a.txt'), 'two\n');
    fs.writeFileSync(path.join(root, 'b.txt'), 'new\n');

    const overview = await gitOverview(root);
    expect(overview.kind).toBe('repo');
    if (overview.kind !== 'repo') return;
    expect(overview.branch).toBe('main');
    expect(overview.ahead).toBe(0);
    expect(overview.behind).toBe(0);
    expect(overview.changes).toEqual(expect.arrayContaining([
      { path: 'a.txt', status: 'M', staged: false },
      { path: 'b.txt', status: '?', staged: false },
    ]));
    expect(overview.commits).toHaveLength(1);
    expect(overview.commits[0]?.subject).toBe('first');
    expect(overview.commits[0]?.hash).toMatch(/^[0-9a-f]+$/);
    expect(overview.commits[0]?.labels).toContain('HEAD');
    expect(overview.commits[0]?.labels).toContain('main');
    expect(overview.branches).toEqual(['main']);
    expect(overview.upstream).toBeNull();
    expect(overview.githubRepo).toBeNull();
    expect(overview.defaultBranch).toBe('main');
  });

  it('switches and creates branches, pushes to origin, fetches and pulls; failures come back as text', async () => {
    const base = fs.mkdtempSync(path.join(tmp, 'ops-'));
    const remote = path.join(base, 'remote.git');
    const root = path.join(base, 'work');
    const run = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    execFileSync('git', ['init', '-q', '-b', 'main', root]);
    run(root, 'config', 'user.name', 't');
    run(root, 'config', 'user.email', 't@example.invalid');
    fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
    run(root, 'add', 'a.txt');
    run(root, 'commit', '-q', '-m', 'first');

    // No origin yet: push fails with git's own message, not an exception.
    const noRemote = await gitPush(root);
    expect(noRemote.ok).toBe(false);
    if (!noRemote.ok) expect(noRemote.error.length).toBeGreaterThan(0);
    const pullNoUpstream = await gitPull(root);
    expect(pullNoUpstream.ok).toBe(false);

    run(root, 'remote', 'add', 'origin', remote);
    const pushed = await gitPush(root);
    expect(pushed.ok).toBe(true);
    if (pushed.ok && pushed.overview.kind === 'repo') {
      expect(pushed.overview.upstream).toBe('origin/main');
      expect(pushed.overview.commits[0]?.labels).toEqual(expect.arrayContaining(['HEAD', 'main', 'origin/main']));
    }
    expect((await gitFetch(root)).ok).toBe(true);
    expect((await gitPull(root)).ok).toBe(true);

    const created = await gitCreateBranch(root, 'feat/x');
    expect(created.ok && created.overview.kind === 'repo' && created.overview.branch).toBe('feat/x');
    const back = await gitCheckout(root, 'main');
    expect(back.ok && back.overview.kind === 'repo' && back.overview.branches).toEqual(['feat/x', 'main']);

    expect(await gitCheckout(root, 'nope')).toEqual({ ok: false, error: 'No local branch nope' });
    expect(await gitCreateBranch(root, '-x')).toEqual({ ok: false, error: 'Invalid branch name' });
    expect(await gitCreateBranch(root, 'bad..name')).toEqual({ ok: false, error: 'Invalid branch name' });
    expect(await gitFetch(fs.mkdtempSync(path.join(tmp, 'plain-')))).toEqual({ ok: false, error: 'Not a git repository' });
  });

  it('commits every change (tracked and untracked); nothing to commit and an empty message fail as text', async () => {
    const root = fs.mkdtempSync(path.join(tmp, 'commit-'));
    const g = (...a: string[]) => execFileSync('git', ['-C', root, ...a], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    g('init', '-q', '-b', 'main');
    g('config', 'user.name', 't');
    g('config', 'user.email', 't@example.invalid');
    fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
    g('add', 'a.txt');
    g('commit', '-q', '-m', 'first');
    fs.writeFileSync(path.join(root, 'a.txt'), 'two\n');
    fs.writeFileSync(path.join(root, 'b.txt'), 'new\n');

    const done = await gitCommit(root, 'second');
    expect(done.ok).toBe(true);
    if (done.ok && done.overview.kind === 'repo') {
      expect(done.overview.changes).toEqual([]);
      expect(done.overview.commits[0]?.subject).toBe('second');
    }
    expect(g('show', '--name-only', '--pretty=format:', 'HEAD').split('\n').sort()).toEqual(['a.txt', 'b.txt']);

    expect((await gitCommit(root, 'again')).ok).toBe(false);
    expect(await gitCommit(root, '   ')).toEqual({ ok: false, error: 'Empty commit message' });
  });
});
