// Integrations: registry behaviour, GitHub device-flow polling, token confinement to main, disconnect, git auth env.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIntegrationRegistry, type IntegrationProvider } from './registry';
import { createTokenStore } from './token-store';
import { pollForToken, requestDeviceCode, TOKEN_URL, DEVICE_CODE_URL, type FetchLike } from './github/device-flow';
import { createGitHubProvider } from './github/provider';
import { gitHubAuthEnv, runGitWithGitHub } from './github/git-auth';
import { buildHandlers } from '../ipc-handlers';
import { dispatch } from '../../shared/ipc/contract';
import type { Encryptor } from '../../infra/secrets/secret-store';

const TOKEN = 'gho_SECRET_TOKEN_1234567890';
const encryptor = (available = true): Encryptor => ({
  isEncryptionAvailable: () => available,
  encryptString: (s) => Buffer.from(`enc:${Buffer.from(s).toString('base64')}`),
  decryptString: (b) => Buffer.from(b.toString().slice(4), 'base64').toString(),
});

/** A scripted GitHub: token endpoint answers come from `answers`, one per poll. */
function fakeGitHub(answers: Record<string, unknown>[]) {
  const polls: string[] = [];
  const fetch: FetchLike = async (url, init) => {
    if (url === DEVICE_CODE_URL) {
      expect(init.body).not.toMatch(/client_secret/);
      return { ok: true, status: 200, json: async () => ({ device_code: 'DEV-CODE', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 }) };
    }
    if (url === TOKEN_URL) {
      polls.push(init.body);
      expect(init.body).not.toMatch(/client_secret/);
      const a = answers.shift() ?? { error: 'authorization_pending' };
      return { ok: true, status: 200, json: async () => a };
    }
    throw new Error(`unexpected ${url}`);
  };
  return { fetch, polls };
}

function clock() {
  let t = 1_000_000;
  const slept: number[] = [];
  return { now: () => t, sleep: async (ms: number, signal: AbortSignal) => { if (signal.aborted) throw new Error('aborted'); slept.push(ms); t += ms; }, slept };
}

const code = { deviceCode: 'DEV-CODE', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresIn: 60, interval: 5 };

describe('device flow polling', () => {
  it('keeps polling while pending and returns the token', async () => {
    const gh = fakeGitHub([{ error: 'authorization_pending' }, { error: 'authorization_pending' }, { access_token: TOKEN, token_type: 'bearer' }]);
    const c = clock();
    const r = await pollForToken({ fetch: gh.fetch, sleep: c.sleep, now: c.now, clientId: 'cid', code, signal: new AbortController().signal });
    expect(r).toEqual({ kind: 'token', token: TOKEN });
    expect(c.slept).toEqual([5000, 5000, 5000]);
    expect(gh.polls[0]).toContain('grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code');
  });

  it('adds 5 s on slow_down (or uses the interval GitHub sends)', async () => {
    const gh = fakeGitHub([{ error: 'slow_down' }, { error: 'slow_down', interval: 20 }, { access_token: TOKEN }]);
    const c = clock();
    await pollForToken({ fetch: gh.fetch, sleep: c.sleep, now: c.now, clientId: 'cid', code, signal: new AbortController().signal });
    expect(c.slept).toEqual([5000, 10_000, 20_000]);
  });

  it('reports expired_token and access_denied', async () => {
    for (const [error, kind] of [['expired_token', 'expired'], ['access_denied', 'denied']] as const) {
      const c = clock();
      const r = await pollForToken({ fetch: fakeGitHub([{ error }]).fetch, sleep: c.sleep, now: c.now, clientId: 'cid', code, signal: new AbortController().signal });
      expect(r.kind).toBe(kind);
    }
  });

  it('expires on its own after expires_in, and stops on cancel', async () => {
    const c = clock();
    const r = await pollForToken({ fetch: fakeGitHub([]).fetch, sleep: c.sleep, now: c.now, clientId: 'cid', code: { ...code, expiresIn: 12 }, signal: new AbortController().signal });
    expect(r.kind).toBe('expired');
    const ac = new AbortController();
    ac.abort();
    expect((await pollForToken({ fetch: fakeGitHub([]).fetch, sleep: c.sleep, now: c.now, clientId: 'cid', code, signal: ac.signal })).kind).toBe('cancelled');
  });

  it('accepts only a github.com verification page', async () => {
    const fetch: FetchLike = async () => ({ ok: true, status: 200, json: async () => ({ device_code: 'd', user_code: 'u', verification_uri: 'https://evil.example/device' }) });
    expect((await requestDeviceCode(fetch, 'cid', ['repo'])).verificationUri).toBe('https://github.com/login/device');
  });
});

describe('integrations registry', () => {
  const stub = (id: string, extra: Record<string, unknown> = {}): IntegrationProvider => ({
    id: id as 'github', nameKey: 'n', descriptionKey: 'd', icon: 'github', scopes: [{ id: 'repo', descriptionKey: 's', secret: TOKEN } as never], manageUrl: 'https://github.com/settings',
    getStatus: async () => ({ kind: 'connected', login: 'octo', avatarUrl: null, token: TOKEN } as never),
    connect: async () => ({ kind: 'not-connected', cliDetected: false }), cancelConnect: async () => {}, disconnect: async () => {}, verificationUrl: () => null,
    ...extra,
  });

  it('lists only declared, non-secret fields', async () => {
    const reg = createIntegrationRegistry([stub('github', { token: TOKEN })]);
    const views = await reg.list();
    expect(views).toEqual([{ id: 'github', nameKey: 'n', descriptionKey: 'd', icon: 'github', manageUrl: 'https://github.com/settings', scopes: [{ id: 'repo', descriptionKey: 's' }], status: { kind: 'connected', login: 'octo', avatarUrl: null } }]);
    expect(JSON.stringify(views)).not.toContain(TOKEN);
  });

  it('finds providers by id and rejects duplicates', () => {
    const reg = createIntegrationRegistry([stub('github')]);
    expect(reg.get('github')?.id).toBe('github');
    expect(reg.get('gitlab')).toBeNull();
    expect(() => createIntegrationRegistry([stub('github'), stub('github')])).toThrow(/duplicate/);
  });
});

describe('GitHub provider', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-integ-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const make = (answers: Record<string, unknown>[], enc = encryptor(), clientId = 'Iv1.public') => {
    const tokens = createTokenStore(dir, 'github', enc);
    const c = clock();
    const provider = createGitHubProvider({
      clientId, tokens, fetch: fakeGitHub(answers).fetch, profileFile: path.join(dir, 'github.profile.json'),
      fetchProfile: async (t) => { expect(t).toBe(TOKEN); return { login: 'octocat', avatarUrl: null }; },
      ghCliLoggedIn: async () => true, sleep: c.sleep, now: c.now,
    });
    return { provider, tokens };
  };

  it('connects, stores the token encrypted, and never exposes it over IPC', async () => {
    const { provider, tokens } = make([{ error: 'authorization_pending' }, { access_token: TOKEN }]);
    const reg = createIntegrationRegistry([provider]);
    const h = buildHandlers({} as never, { openExternal: async () => true } as never, { registry: reg, github: {} as never });
    const replies: unknown[] = [];
    const connecting = await dispatch(h, 'integrations:connect', { id: 'github' });
    replies.push(connecting);
    expect(connecting).toMatchObject({ ok: true, value: { status: { kind: 'connecting', userCode: 'ABCD-1234' } } });
    expect(JSON.stringify(connecting)).not.toContain('DEV-CODE'); // the device code stays in main too
    await provider.settled();
    const listed = await dispatch(h, 'integrations:list', {});
    replies.push(listed);
    expect(listed).toMatchObject({ ok: true, value: [{ status: { kind: 'connected', login: 'octocat' } }] });
    for (const r of replies) expect(JSON.stringify(r)).not.toContain(TOKEN);
    // On disk: encrypted only.
    const files = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
    expect(files).not.toContain(TOKEN);
    expect(tokens.load()).toBe(TOKEN);
  });

  it('refuses to store when safeStorage is unavailable', async () => {
    const { provider, tokens } = make([{ access_token: TOKEN }], encryptor(false));
    await provider.connect();
    await provider.settled();
    expect(await provider.getStatus()).toEqual({ kind: 'error', reason: 'storage-unavailable', cliDetected: true });
    expect(tokens.has()).toBe(false);
    expect(fs.readdirSync(dir).join()).not.toContain('token');
  });

  it('shows denied and expired, and cancel returns to not connected', async () => {
    const denied = make([{ error: 'access_denied' }]);
    await denied.provider.connect();
    await denied.provider.settled();
    expect(await denied.provider.getStatus()).toMatchObject({ kind: 'error', reason: 'denied' });
    const cancelled = make([]);
    await cancelled.provider.connect();
    await cancelled.provider.cancelConnect();
    expect(await cancelled.provider.getStatus()).toEqual({ kind: 'not-connected', cliDetected: true });
  });

  it('without a Client ID reports not-configured', async () => {
    const { provider } = make([], encryptor(), '');
    expect(await provider.connect()).toMatchObject({ kind: 'error', reason: 'not-configured' });
  });

  it('disconnect deletes the stored token and profile', async () => {
    const { provider, tokens } = make([{ access_token: TOKEN }]);
    await provider.connect();
    await provider.settled();
    expect(tokens.has()).toBe(true);
    await provider.disconnect();
    expect(tokens.has()).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect((await provider.getStatus()).kind).toBe('not-connected');
  });
});

describe('git credentials for push/pull', () => {
  it('passes the token only through env-scoped config, never in args, and scrubs output', async () => {
    const seen: { args: readonly string[]; env: Readonly<Record<string, string>> | undefined }[] = [];
    const r = await runGitWithGitHub(() => TOKEN, 'D:\\repo', ['push', 'origin', 'main'], async (_cwd, args, opts) => {
      seen.push({ args, env: opts.env });
      return { code: 128, stdout: '', stderr: `fatal: echo ${TOKEN}` };
    });
    expect(seen[0]!.args.join(' ')).not.toContain(TOKEN);
    expect(seen[0]!.args).toEqual(['-c', 'credential.helper=', 'push', 'origin', 'main']);
    expect(seen[0]!.env).toMatchObject({ GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_1: 'http.https://github.com/.extraHeader' });
    expect(Buffer.from(seen[0]!.env!.GIT_CONFIG_VALUE_1!.replace('AUTHORIZATION: basic ', ''), 'base64').toString()).toBe(`x-access-token:${TOKEN}`);
    expect(r.stderr).not.toContain(TOKEN);
  });

  it('refuses non-network commands and bad tokens', async () => {
    await expect(runGitWithGitHub(() => TOKEN, 'D:\\repo', ['config', '--list'], async () => ({ code: 0, stdout: '', stderr: '' }))).rejects.toThrow();
    expect(() => gitHubAuthEnv('a\nb')).toThrow();
  });
});
