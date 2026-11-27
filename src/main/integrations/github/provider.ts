// GitHub integration: OAuth Device Flow with a public Client ID. The token lives only in main (TokenStore).
import fs from 'node:fs';
import path from 'node:path';
import type { IntegrationError, IntegrationStatus } from '../../../shared/integrations';
import type { IntegrationProvider } from '../registry';
import { StorageUnavailableError, type TokenStore } from '../token-store';
import { abortableSleep, pollForToken, requestDeviceCode, type DeviceCode, type FetchLike } from './device-flow';

export const GITHUB_SCOPES = ['repo', 'read:user'] as const;
export const GITHUB_DEVICE_PAGE = 'https://github.com/login/device';

export interface GitHubProfile { readonly login: string; readonly avatarUrl: string | null }

export interface GitHubProviderDeps {
  /** Public OAuth Client ID (build-time config). Empty = not configured. */
  readonly clientId: string;
  readonly tokens: TokenStore;
  readonly fetch: FetchLike;
  /** Looks up the signed-in user with a token (login and avatar only; never the email). */
  readonly fetchProfile: (token: string) => Promise<GitHubProfile>;
  /** Non-secret cache of the profile (login + avatar URL) so Settings doesn't need the network. */
  readonly profileFile: string;
  /** `gh auth status` exit code only; never reads gh's token. */
  readonly ghCliLoggedIn: () => Promise<boolean>;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly now?: () => number;
  readonly log?: (msg: string, data?: Record<string, unknown>) => void;
}

export interface GitHubProvider extends IntegrationProvider {
  /** Resolves when the current connect attempt finishes (tests). */
  settled(): Promise<void>;
}

export function manageUrl(clientId: string): string {
  return clientId ? `https://github.com/settings/connections/applications/${encodeURIComponent(clientId)}` : 'https://github.com/settings/applications';
}

export function createGitHubProvider(deps: GitHubProviderDeps): GitHubProvider {
  const now = deps.now ?? Date.now;
  let flow: { code: DeviceCode; abort: AbortController; expiresAt: number; done: Promise<void> } | null = null;
  let lastError: IntegrationError | null = null;
  let profile: GitHubProfile | null = readProfile();

  function readProfile(): GitHubProfile | null {
    try {
      const o = JSON.parse(fs.readFileSync(deps.profileFile, 'utf8')) as Record<string, unknown>;
      return typeof o.login === 'string' ? { login: o.login, avatarUrl: typeof o.avatarUrl === 'string' ? o.avatarUrl : null } : null;
    } catch { return null; }
  }
  function writeProfile(p: GitHubProfile | null) {
    if (p === null) { fs.rmSync(deps.profileFile, { force: true }); return; }
    fs.mkdirSync(path.dirname(deps.profileFile), { recursive: true });
    fs.writeFileSync(deps.profileFile, JSON.stringify({ login: p.login, avatarUrl: p.avatarUrl }));
  }

  async function finish(code: DeviceCode, abort: AbortController) {
    const outcome = await pollForToken({ fetch: deps.fetch, sleep: deps.sleep ?? abortableSleep, now, clientId: deps.clientId, code, signal: abort.signal });
    if (flow?.abort !== abort) return; // superseded
    flow = null;
    if (outcome.kind === 'cancelled') return;
    if (outcome.kind === 'expired' || outcome.kind === 'denied') { lastError = outcome.kind; return; }
    if (outcome.kind === 'error') { lastError = 'unknown'; deps.log?.('github device flow failed', { code: outcome.code }); return; }
    try {
      deps.tokens.save(outcome.token);
    } catch (e) {
      lastError = e instanceof StorageUnavailableError ? 'storage-unavailable' : 'unknown';
      return;
    }
    try { profile = await deps.fetchProfile(outcome.token); writeProfile(profile); } catch { profile = null; }
    lastError = null;
  }

  const notConnected = async (): Promise<IntegrationStatus> => {
    const cliDetected = await deps.ghCliLoggedIn().catch(() => false);
    return lastError ? { kind: 'error', reason: lastError, cliDetected } : { kind: 'not-connected', cliDetected };
  };

  const provider: GitHubProvider = {
    id: 'github',
    nameKey: 'integrations.githubName',
    descriptionKey: 'integrations.githubDesc',
    icon: 'github',
    scopes: [
      { id: 'repo', descriptionKey: 'integrations.scopeRepo' },
      { id: 'read:user', descriptionKey: 'integrations.scopeReadUser' },
    ],
    manageUrl: manageUrl(deps.clientId),
    async getStatus() {
      if (flow) {
        if (now() < flow.expiresAt) return { kind: 'connecting', userCode: flow.code.userCode, verificationUri: flow.code.verificationUri, expiresAt: new Date(flow.expiresAt).toISOString() };
      }
      if (deps.tokens.has()) {
        if (!profile) {
          const token = deps.tokens.load();
          if (token) { try { profile = await deps.fetchProfile(token); writeProfile(profile); } catch { /* offline: show the cached state */ } }
        }
        return { kind: 'connected', login: profile?.login ?? 'GitHub', avatarUrl: profile?.avatarUrl ?? null };
      }
      return notConnected();
    },
    async connect() {
      if (!deps.clientId) { lastError = 'not-configured'; return provider.getStatus(); }
      await provider.cancelConnect();
      lastError = null;
      let code: DeviceCode;
      try { code = await requestDeviceCode(deps.fetch, deps.clientId, GITHUB_SCOPES); } catch { lastError = 'network'; return provider.getStatus(); }
      const abort = new AbortController();
      const entry = { code, abort, expiresAt: now() + code.expiresIn * 1000, done: Promise.resolve() };
      flow = entry;
      entry.done = finish(code, abort).catch(() => { lastError = 'unknown'; });
      return provider.getStatus();
    },
    async cancelConnect() {
      const f = flow;
      flow = null;
      f?.abort.abort();
      lastError = null;
    },
    async disconnect() {
      await provider.cancelConnect();
      deps.tokens.remove();
      profile = null;
      writeProfile(null);
    },
    verificationUrl() {
      const uri = flow?.code.verificationUri ?? GITHUB_DEVICE_PAGE;
      return /^https:\/\/github\.com\//.test(uri) ? uri : GITHUB_DEVICE_PAGE;
    },
    settled: async () => { await flow?.done; },
  };
  return provider;
}
