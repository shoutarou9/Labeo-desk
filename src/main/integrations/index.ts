// Builds the integrations registry for the app. To add an integration: write its provider file and add it here.
import path from 'node:path';
import type { Encryptor } from '../../infra/secrets/secret-store';
import { createIntegrationRegistry, type IntegrationRegistry } from './registry';
import { createTokenStore } from './token-store';
import { createGitHubProvider, type GitHubProvider } from './github/provider';
import { createGitHubService, fetchProfile, type GitHubService } from './github/service';
import { cachedGhCli } from './github/gh-cli';
import { runGitWithGitHub } from './github/git-auth';
import type { GitResult } from '../../infra/git/git';
import type { FetchLike } from './github/device-flow';

declare const __LABEO_GITHUB_CLIENT_ID__: string | undefined;

/** The public GitHub OAuth Client ID, fixed at build time (`LABEO_GITHUB_CLIENT_ID=... npm run build`). Not a secret. */
export const githubClientId: string = typeof __LABEO_GITHUB_CLIENT_ID__ === 'string' ? __LABEO_GITHUB_CLIENT_ID__ : '';

export interface Integrations {
  readonly registry: IntegrationRegistry;
  readonly github: GitHubService;
  readonly githubProvider: GitHubProvider;
  /** For agent git push/pull: credentials go only to that git process. */
  gitWithGitHub(cwd: string, args: readonly string[]): Promise<GitResult>;
}

export function createIntegrations(deps: { readonly dataRoot: string; readonly encryptor: Encryptor; readonly clientId?: string; readonly fetch?: FetchLike; readonly log?: (m: string, d?: Record<string, unknown>) => void }): Integrations {
  const dir = path.join(deps.dataRoot, 'integrations');
  const tokens = createTokenStore(dir, 'github', deps.encryptor);
  const githubProvider = createGitHubProvider({
    clientId: deps.clientId ?? githubClientId,
    tokens,
    fetch: deps.fetch ?? (globalThis.fetch as unknown as FetchLike),
    fetchProfile: (t) => fetchProfile(t),
    profileFile: path.join(dir, 'github.profile.json'),
    ghCliLoggedIn: cachedGhCli(),
    ...(deps.log ? { log: deps.log } : {}),
  });
  return {
    registry: createIntegrationRegistry([githubProvider]),
    github: createGitHubService(() => tokens.load()),
    githubProvider,
    gitWithGitHub: (cwd, args) => runGitWithGitHub(() => tokens.load(), cwd, args),
  };
}
