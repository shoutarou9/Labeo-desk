// Git overview and the panel's operations (checkout, new branch, fetch, pull, push, commit) for the sidebar.
import type { GitChange, GitChangeStatus, GitCommit, GitOpResult, GitOverview } from '../../shared/git-overview';
import { git, type GitResult } from './git';

export type { GitChange, GitChangeStatus, GitCommit, GitOpResult, GitOverview };

const STATUS: ReadonlySet<string> = new Set(['M', 'A', 'D', 'R', 'C', 'U', '?', '!']);

const letter = (c: string): GitChangeStatus => (STATUS.has(c) ? (c as GitChangeStatus) : 'M');

/** Parses `git status --porcelain=v1` into one row per path. */
export function parsePorcelain(stdout: string): GitChange[] {
  const out: GitChange[] = [];
  for (const raw of stdout.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.length < 4) continue;
    const x = line[0]!;
    const y = line[1]!;
    let file = line.slice(3);
    const arrow = file.lastIndexOf(' -> ');
    if (arrow >= 0) file = file.slice(arrow + 4);
    if (!file) continue;
    const staged = x !== ' ' && x !== '?';
    const primary = y !== ' ' ? y : x;
    out.push({ path: file, status: letter(primary), staged });
  }
  return out;
}

/** `HEAD -> main, origin/main, tag: v1` (with or without parens) → `['HEAD', 'main', 'origin/main', 'v1']`. */
export function parseDecorations(raw: string): string[] {
  const inner = raw.trim().replace(/^\(|\)$/g, '').trim();
  if (!inner) return [];
  const labels: string[] = [];
  for (const part of inner.split(',')) {
    let s = part.trim();
    if (!s) continue;
    if (s.startsWith('HEAD -> ')) {
      labels.push('HEAD');
      s = s.slice('HEAD -> '.length).trim();
    } else if (s === 'HEAD') { labels.push('HEAD'); continue; }
    if (s.startsWith('tag: ')) s = s.slice(5).trim();
    s = s.replace(/^refs\/(heads|remotes|tags)\//, '');
    // origin/HEAD only repeats where origin's default branch is.
    if (s && !s.endsWith('/HEAD')) labels.push(s);
  }
  return labels;
}

function parseLog(stdout: string): GitCommit[] {
  const commits: GitCommit[] = [];
  for (const row of stdout.split('\n')) {
    const [hash = '', parentsRaw = '', subject = '', deco = ''] = row.replace(/\r$/, '').split('\0');
    if (!hash) continue;
    commits.push({ hash, parents: parentsRaw.trim() ? parentsRaw.trim().split(/\s+/) : [], subject, labels: parseDecorations(deco) });
  }
  return commits;
}

/** GitHub `owner`/`repo` from an origin URL (HTTPS or SSH). Trailing `.git` is dropped. */
export function parseGitHubRemote(url: string): { owner: string; repo: string } | null {
  const s = url.trim().replace(/\/+$/, '');
  const m = s.match(/^(?:https?:\/\/(?:[^@/]+@)?(?:www\.)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([^/]+)\/([^/]+?)(?:\.git)?$/i);
  return m?.[1] && m[2] ? { owner: m[1], repo: m[2] } : null;
}

/** A short, readable message from a failed git run: the first `fatal:`/`error:` line, else the first line. */
export function gitError(r: GitResult): string {
  const lines = `${r.stderr}\n${r.stdout}`.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const main = lines.find((l) => /^(fatal|error):/i.test(l)) ?? lines[0] ?? `git exited with ${r.code}`;
  return main.replace(/^(fatal|error):\s*/i, '').slice(0, 300);
}

async function toplevel(cwd: string): Promise<string | null> {
  try {
    const top = await git(cwd, ['rev-parse', '--show-toplevel']);
    return top.code === 0 && top.stdout.trim() ? top.stdout.trim() : null;
  } catch (e) {
    if ((e as { gitMissing?: boolean })?.gitMissing) return null;
    throw e;
  }
}

/**
 * Overview of `cwd` as a git work tree. Not a repo / missing git / empty path → `unavailable`
 * (never throws for those cases).
 */
export async function gitOverview(cwd: string | null | undefined): Promise<GitOverview> {
  if (!cwd || !cwd.trim()) return { kind: 'unavailable' };
  const root = await toplevel(cwd);
  if (!root) return { kind: 'unavailable' };

  const [branchR, porcelainR, logR, abR, branchesR, upstreamR, originR, headR] = await Promise.all([
    git(root, ['branch', '--show-current']),
    git(root, ['status', '--porcelain=v1']),
    git(root, ['log', 'HEAD', '--branches', '--remotes', '--topo-order', '-n', '30', '--pretty=format:%h%x00%p%x00%s%x00%D']),
    git(root, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']),
    git(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']),
    git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']),
    git(root, ['remote', 'get-url', 'origin']),
    git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']),
  ]);

  let branch = branchR.code === 0 ? branchR.stdout.trim() : '';
  if (!branch) {
    const short = await git(root, ['rev-parse', '--short', 'HEAD']);
    branch = short.code === 0 && short.stdout.trim() ? short.stdout.trim() : 'HEAD';
  }

  let ahead = 0;
  let behind = 0;
  if (abR.code === 0) {
    const [a = '0', b = '0'] = abR.stdout.trim().split(/\s+/);
    ahead = Number.parseInt(a, 10) || 0;
    behind = Number.parseInt(b, 10) || 0;
  }

  const branches = branchesR.code === 0 ? branchesR.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
  const originHead = headR.code === 0 ? headR.stdout.trim().replace(/^origin\//, '') : '';
  const defaultBranch = originHead || (branches.includes('main') ? 'main' : branches.includes('master') ? 'master' : null);

  return {
    kind: 'repo',
    branch,
    branches,
    upstream: upstreamR.code === 0 && upstreamR.stdout.trim() ? upstreamR.stdout.trim() : null,
    ahead,
    behind,
    changes: porcelainR.code === 0 ? parsePorcelain(porcelainR.stdout) : [],
    commits: logR.code === 0 ? parseLog(logR.stdout) : [],
    githubRepo: originR.code === 0 ? parseGitHubRemote(originR.stdout) : null,
    defaultBranch,
  };
}

/** Runs one git command in the repo, then returns the fresh overview, or the error text. Never throws. */
async function op(cwd: string, steps: (root: string) => Promise<GitResult | string>): Promise<GitOpResult> {
  try {
    const root = await toplevel(cwd);
    if (!root) return { ok: false, error: 'Not a git repository' };
    const r = await steps(root);
    if (typeof r === 'string') return { ok: false, error: r };
    if (r.code !== 0) return { ok: false, error: gitError(r) };
    return { ok: true, overview: await gitOverview(root) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message.slice(0, 300) : 'git failed' };
  }
}

/** Branch names go to git as arguments: refuse anything git would not accept as a branch, or read as an option. */
async function badBranch(root: string, name: string): Promise<string | null> {
  if (!name || name.startsWith('-')) return 'Invalid branch name';
  const r = await git(root, ['check-ref-format', '--branch', name]);
  return r.code === 0 ? null : 'Invalid branch name';
}

export const gitCheckout = (cwd: string, branch: string) => op(cwd, async (root) => {
  const bad = await badBranch(root, branch);
  if (bad) return bad;
  const exists = await git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (exists.code !== 0) return `No local branch ${branch}`;
  return git(root, ['checkout', branch, '--']);
});

export const gitCreateBranch = (cwd: string, branch: string) => op(cwd, async (root) => (await badBranch(root, branch)) ?? git(root, ['checkout', '-b', branch]));

export const gitFetch = (cwd: string) => op(cwd, (root) => git(root, ['fetch', '--prune']));

export const gitPull = (cwd: string) => op(cwd, (root) => git(root, ['pull', '--ff-only']));

export const gitPush = (cwd: string) => op(cwd, async (root) => {
  const up = await git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']);
  if (up.code === 0 && up.stdout.trim()) return git(root, ['push']);
  const cur = (await git(root, ['branch', '--show-current'])).stdout.trim();
  if (!cur) return 'Detached HEAD: switch to a branch before pushing';
  return git(root, ['push', '-u', 'origin', cur]);
});

export const gitCommit = (cwd: string, message: string) => op(cwd, async (root) => {
  if (!message.trim()) return 'Empty commit message';
  const add = await git(root, ['add', '-A']);
  return add.code !== 0 ? add : git(root, ['commit', '-m', message]);
});
