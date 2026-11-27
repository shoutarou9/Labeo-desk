// Main-process GitHub API service (@octokit/rest). Results are plain, non-secret fields only.
import { Octokit } from '@octokit/rest';
import type { GitHubIssue, GitHubPullRequest, GitHubRepo } from '../../../shared/github';
import type { GitHubProfile } from './provider';

export class GitHubNotConnectedError extends Error { constructor() { super('GitHub is not connected'); } }

export interface GitHubService {
  listRepos(page: number): Promise<readonly GitHubRepo[]>;
  createRepo(r: { name: string; description?: string | undefined; private: boolean }): Promise<GitHubRepo>;
  createPullRequest(r: { owner: string; repo: string; title: string; head: string; base: string; body?: string | undefined; draft?: boolean | undefined }): Promise<GitHubPullRequest>;
  listIssues(r: { owner: string; repo: string; state: 'open' | 'closed' | 'all'; page: number }): Promise<readonly GitHubIssue[]>;
  createIssue(r: { owner: string; repo: string; title: string; body?: string | undefined }): Promise<GitHubIssue>;
}

const UA = 'Labeo';
type OctokitLike = Pick<Octokit, 'rest'>;

export function createOctokit(token: string): OctokitLike {
  return new Octokit({ auth: token, userAgent: UA, log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } });
}

/**
 * Login and avatar only (never the email). The avatar is downloaded here and returned as a small data URL, because the
 * renderer's CSP allows no remote images.
 */
export async function fetchProfile(token: string, make: (t: string) => OctokitLike = createOctokit, get: typeof fetch = fetch): Promise<GitHubProfile> {
  const { data } = await make(token).rest.users.getAuthenticated();
  return { login: data.login, avatarUrl: await avatarDataUrl(data.avatar_url, get) };
}

async function avatarDataUrl(url: string | null | undefined, get: typeof fetch): Promise<string | null> {
  if (!url || !/^https:\/\/avatars\.githubusercontent\.com\//.test(url)) return null;
  try {
    const u = new URL(url);
    u.searchParams.set('s', '64');
    const res = await get(u.toString());
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !/^image\/(png|jpeg|gif|webp)$/.test(type)) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    return bytes.byteLength <= 200_000 ? `data:${type};base64,${bytes.toString('base64')}` : null;
  } catch { return null; }
}

const repo = (r: { id: number; name: string; full_name: string; private: boolean; html_url: string; default_branch?: string | undefined; owner: { login: string } }): GitHubRepo =>
  ({ id: r.id, name: r.name, fullName: r.full_name, owner: r.owner.login, private: r.private, htmlUrl: r.html_url, defaultBranch: r.default_branch ?? 'main' });
const issue = (i: { number: number; title: string; state: string; html_url: string; pull_request?: unknown }): GitHubIssue =>
  ({ number: i.number, title: i.title, state: i.state === 'closed' ? 'closed' : 'open', htmlUrl: i.html_url, isPullRequest: i.pull_request !== undefined && i.pull_request !== null });

export function createGitHubService(loadToken: () => string | null, make: (t: string) => OctokitLike = createOctokit): GitHubService {
  const kit = () => {
    const t = loadToken();
    if (!t) throw new GitHubNotConnectedError();
    return make(t).rest;
  };
  return {
    async listRepos(page) {
      const { data } = await kit().repos.listForAuthenticatedUser({ per_page: 50, page, sort: 'updated' });
      return data.map(repo);
    },
    async createRepo(r) {
      const { data } = await kit().repos.createForAuthenticatedUser({ name: r.name, private: r.private, ...(r.description ? { description: r.description } : {}) });
      return repo(data);
    },
    async createPullRequest(r) {
      const { data } = await kit().pulls.create({ owner: r.owner, repo: r.repo, title: r.title, head: r.head, base: r.base, ...(r.body ? { body: r.body } : {}), ...(r.draft ? { draft: true } : {}) });
      return { number: data.number, title: data.title, htmlUrl: data.html_url, state: data.state === 'closed' ? 'closed' : 'open' };
    },
    async listIssues(r) {
      const { data } = await kit().issues.listForRepo({ owner: r.owner, repo: r.repo, state: r.state, per_page: 50, page: r.page });
      return data.map(issue);
    },
    async createIssue(r) {
      const { data } = await kit().issues.create({ owner: r.owner, repo: r.repo, title: r.title, ...(r.body ? { body: r.body } : {}) });
      return issue(data);
    },
  };
}
