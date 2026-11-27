// "Sign in with Cursor" persistence: save → restart → read, the status Settings and Auto see after a restart, and save
// failures that must surface (never a silent "not signed in" later). In-memory stand-in for Credential Manager; the
// real one is covered by src/infra/secrets/secrets.test.ts and src/main/m4-orchestration.test.ts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../infra/db/database';
import { createAgentAuthStore } from '../../infra/db/agent-auth-store';
import { createSecretStore, CREDENTIAL_SERVICE, type CredentialEntryFactory, type Encryptor } from '../../infra/secrets/secret-store';
import type { AgentAdapter } from '../../core/types/adapter';
import type { AgentId, IsoTimestamp } from '../../core/types/primitives';
import type { VendorSignInState } from '../../core/types/signin';
import type { RunHostFactory } from '../orchestrator/run-orchestrator';
import { AgentAuthService } from './agent-auth-service';
import { AgentSignInService } from './agent-sign-in-service';
import { AgentPanel } from './agent-panel';
import { agentReady } from '../../renderer/features/tasks/agent-ready';
import { CURSOR_CAPABILITIES } from '../../adapters/cursor-cli/capabilities';

const AGENT = 'cursor-cli' as AgentId;
const KEY = 'key_minted_for_test_not_real_0001';
const encryptor: Encryptor = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() };

/** Windows Credential Manager stand-in that outlives "restarts" (like the real one). Keyed by service + account. */
function fakeVault(opts: { failWrites?: boolean } = {}) {
  const entries = new Map<string, string>();
  const factory: CredentialEntryFactory = (service, account) => {
    const k = `${account}.${service}`;
    return {
      setPassword: (p) => { if (opts.failWrites) throw new Error('Credential Manager unavailable'); entries.set(k, p); },
      getPassword: () => entries.get(k) ?? null,
      deletePassword: () => entries.delete(k),
    };
  };
  return { entries, factory };
}

const adapter = (mint: () => Promise<{ ok: true; value: { apiKey: string; backendUrl: string; expiresAt: IsoTimestamp | null } } | { ok: false; error: 'unknown' }>) => ({
  id: AGENT, displayName: 'Cursor', mark: 'cursor', models: [{ id: null, label: 'Default' }],
  authModes: [{ mode: 'api-key', legalStatus: 'cleared', envVar: 'CURSOR_API_KEY', conflictingEnvVars: [], signIn: { kind: 'cursor-sdk-login', legalStatus: 'cleared', apiKeyNameTemplate: 'Labeo - {machine}', timeoutMs: 300_000 } }],
  signIn: { run: async (_h: unknown, _r: unknown, progress: (p: { kind: 'login-url'; url: string } | { kind: 'verifying' }) => void) => { progress({ kind: 'login-url', url: 'https://cursor.example/login' }); progress({ kind: 'verifying' }); return mint(); } },
}) as unknown as AgentAdapter;

const hosts: RunHostFactory = { create: async () => ({ killAll: async () => {} }) as never };
const dirs: string[] = [];
const dbs: Db[] = [];
afterEach(() => { for (const d of dbs.splice(0)) { try { d.close(); } catch { /* closed */ } } for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

/** One "app start": fresh services over the same database file and the same vault, like main does at startup. */
function start(dbFile: string, vault: CredentialEntryFactory, a: AgentAdapter, log: (m: string, d: Record<string, unknown>) => void = () => {}) {
  const db = openDatabase(dbFile);
  dbs.push(db);
  const clock = { now: () => new Date().toISOString() as IsoTimestamp };
  const secrets = createSecretStore({ db, encryptor, credentials: vault, now: clock.now });
  const registry = { get: (id: AgentId) => (id === AGENT ? a : null) };
  const auth = new AgentAuthService({ store: createAgentAuthStore(db), secrets, adapters: registry, clock });
  const states: VendorSignInState[] = [];
  const signIn = new AgentSignInService({
    adapters: registry, auth, hosts, runs: { cancelRunsUsing: async () => 0 }, clock, ids: { next: <T extends string>() => 'id' as T },
    machineName: 'PC', onState: (_id, s) => states.push(s), log,
  });
  const panel = new AgentPanel({
    adapters: () => [a], probe: async () => ({ status: 'ready', version: '1', executable: 'x', auth: { kind: 'unknown' }, capabilities: CURSOR_CAPABILITIES } as never),
    host: async () => ({}) as never, auth, signInState: (id) => signIn.state(id), allowPendingAuthModes: false,
  });
  return { db, secrets, auth, signIn, panel, states };
}

function tmpDb(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-signin-'));
  dirs.push(d);
  return path.join(d, 'labeo.db');
}

describe('Sign in with Cursor: persistence across restarts', () => {
  it('save → restart → read: the key and its index survive, and runs get the same key', async () => {
    const file = tmpDb();
    const vault = fakeVault();
    const a = adapter(async () => ({ ok: true, value: { apiKey: KEY, backendUrl: 'https://api.example', expiresAt: null } }));
    const first = start(file, vault.factory, a);
    expect(await first.signIn.start(AGENT)).toEqual({ ok: true, value: undefined });
    const ref = first.auth.signInInfo(AGENT)!.ref;
    // Same service name for the write and every later read.
    expect([...vault.entries.keys()]).toEqual([`${ref}.${CREDENTIAL_SERVICE}`]);
    first.db.close();

    const second = start(file, vault.factory, a);
    expect(second.auth.signInInfo(AGENT)?.ref).toBe(ref);
    expect(second.auth.authFor(AGENT)).toEqual({ mode: 'api-key', secret: ref, source: 'labeo-sign-in' });
    expect(await second.secrets.reveal(ref)).toBe(KEY); // read back in-process only; never printed
  });

  it('status after a restart: Settings shows signed in with the signed-in key, and Auto/the picker see Cursor as ready', async () => {
    const file = tmpDb();
    const vault = fakeVault();
    const a = adapter(async () => ({ ok: true, value: { apiKey: KEY, backendUrl: 'https://api.example', expiresAt: null } }));
    await start(file, vault.factory, a).signIn.start(AGENT);
    dbs[0]!.close();

    const after = start(file, vault.factory, a);
    // Read before anything else runs (no sign-in push, no account check): the stored index alone decides.
    expect(after.signIn.state(AGENT).status).toBe('succeeded');
    await after.panel.refresh();
    const view = after.panel.list().find((v) => v.id === AGENT)!;
    expect(view.auth).toMatchObject({ mode: 'api-key', hasPastedKey: false, hasSignedInKey: true, offersSignIn: true });
    expect(view.auth.signIn.status).toBe('succeeded');
    expect(agentReady(view).ok).toBe(true);
  });

  it('a key that cannot be saved ends in failed/save-failed (start resolves, nothing half-saved, no key in the log)', async () => {
    const file = tmpDb();
    const vault = fakeVault({ failWrites: true });
    const logs: [string, Record<string, unknown>][] = [];
    const a = adapter(async () => ({ ok: true, value: { apiKey: KEY, backendUrl: 'https://api.example', expiresAt: null } }));
    const app = start(file, vault.factory, a, (m, d) => logs.push([m, d]));
    expect(await app.signIn.start(AGENT)).toEqual({ ok: false, error: 'save-failed' });
    expect(app.signIn.state(AGENT)).toMatchObject({ status: 'failed', reason: 'save-failed' });
    expect(app.states.at(-1)).toMatchObject({ status: 'failed', reason: 'save-failed' });
    expect(app.auth.signInInfo(AGENT)).toBeNull();
    expect(vault.entries.size).toBe(0);
    expect(logs.length).toBe(1);
    expect(JSON.stringify(logs)).not.toContain(KEY);
  });

  it('if the settings index cannot be written, the Credential Manager entry is removed again', async () => {
    const vault = fakeVault();
    const store = { get: () => null, put: () => { throw new Error('disk full'); } };
    const db = openDatabase(':memory:');
    dbs.push(db);
    const secrets = createSecretStore({ db, encryptor, credentials: vault.factory, now: () => new Date().toISOString() });
    const auth = new AgentAuthService({ store, secrets, adapters: { get: () => null }, clock: { now: () => new Date().toISOString() as IsoTimestamp } });
    await expect(auth.saveSignIn(AGENT, { apiKey: KEY, backendUrl: 'https://api.example', expiresAt: null }, 'Labeo - PC')).rejects.toThrow(/disk full/);
    expect(vault.entries.size).toBe(0);
  });

  it('an unexpected error during sign-in ends in failed (never stuck on "Checking the key…")', async () => {
    const a = adapter(async () => { throw new Error('worker crashed'); });
    const app = start(tmpDb(), fakeVault().factory, a);
    expect(await app.signIn.start(AGENT)).toEqual({ ok: false, error: 'unknown' });
    expect(app.signIn.state(AGENT)).toMatchObject({ status: 'failed', reason: 'unknown' });
  });
});
