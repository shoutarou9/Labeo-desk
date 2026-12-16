// M4 orchestration at zero cost: the real Cursor adapter and worker (fake SDK for the networked parts, real local.fs
// tree), the real supervisor, real Windows Credential Manager. Sign-in, key precedence, expiry, sign out.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { composeHeadless } from './headless';
import { CURSOR_WORKER, CURSOR_FAKE_SDK } from '../adapters/cursor-cli/paths.test-util';
import { createCursorAdapter, CURSOR_AGENT_ID } from '../adapters/cursor-cli';
import { SUPERVISOR, TSX_RUNNER, ROOT, waitFor } from '../infra/process/test-host.test-util';
import type { AbsolutePath, IsoTimestamp, TaskId } from '../core/types/primitives';
import type { VendorSignInState } from '../core/types/signin';
import { createAgentAuthStore } from '../infra/db/agent-auth-store';

const WORKER = CURSOR_WORKER;
const FAKE_SDK = CURSOR_FAKE_SDK;
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'labeo m4o ラベオ ')));
const cleanups: (() => Promise<void>)[] = [];
afterAll(async () => { for (const c of cleanups) await c(); for (let i = 0; i < 20; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); } } });
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const enc = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
let n = 0;
const dir = (label: string) => { const d = path.join(tmp, `${label}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };

function repo(): string {
  const r = dir('repo');
  g(r, 'init', '-q', '-b', 'main');
  g(r, 'config', 'user.name', 'Aiko'); g(r, 'config', 'user.email', 'aiko@example.com');
  fs.writeFileSync(path.join(r, 'README.md'), '# app\n');
  g(r, 'add', '-A'); g(r, 'commit', '-q', '-m', 'init');
  return r;
}
function labeo(dataRoot = dir('data'), states: VendorSignInState[] = []) {
  const a = composeHeadless({
    dataRoot, supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, graceMs: 2000, machineName: 'TESTPC',
    adapters: [createCursorAdapter({ workerModule: WORKER, fakeSdkModule: FAKE_SDK, graceMs: 2000 })],
    onSignInState: (_id, s) => states.push(s),
  });
  // Every Credential Manager entry a test creates is removed afterwards.
  cleanups.push(async () => { try { await a.signIn.signOut(CURSOR_AGENT_ID); await a.auth.removePastedKey(CURSOR_AGENT_ID); } catch { /* closed */ } });
  return { a, dataRoot, states };
}
async function task(a: ReturnType<typeof composeHeadless>, instruction: string) {
  const p = await a.projects.add(repo());
  if (!p.ok) throw new Error('add failed');
  const t = await a.tasks.create({ projectId: p.value.id, agentId: CURSOR_AGENT_ID, instruction });
  if (!t.ok) throw new Error('create failed');
  return t.value.id;
}
const runOf = (a: ReturnType<typeof composeHeadless>, id: string) => a.uow.transaction((tx) => tx.runs.get(id as never));

describe('M4 orchestration with the Cursor adapter (fake SDK, real tree, real Credential Manager)', () => {
  it('"Sign in with Cursor": URL → verifying → succeeded; key in Credential Manager named "Labeo - <machine>"; survives a restart; runs use it', async () => {
    const { a, dataRoot, states } = labeo();
    const r = await a.signIn.start(CURSOR_AGENT_ID);
    expect(r).toEqual({ ok: true, value: undefined });
    expect(states.map((s) => s.status)).toEqual(['waiting-for-browser', 'verifying', 'succeeded']);
    const s = a.signIn.state(CURSOR_AGENT_ID);
    expect(s.status === 'succeeded' && s.credential).toMatchObject({ keyName: 'Labeo - TESTPC', backendUrl: 'https://api2.cursor.sh' });
    const info = a.auth.signInInfo(CURSOR_AGENT_ID);
    expect(info?.ref.startsWith('cm:')).toBe(true); // Windows Credential Manager
    expect(await a.secrets.reveal(info!.ref)).toMatch(/^key_fake_minted_/);
    expect(JSON.stringify(a.db.prepare('SELECT doc FROM settings').all())).not.toContain('key_fake'); // settings hold the ref, never the key
    a.close();
    // Restart: the stored credential is the truth for the resting state.
    const b = labeo(dataRoot).a;
    expect(b.signIn.state(CURSOR_AGENT_ID).status).toBe('succeeded');
    const runId = await b.orchestrator.run(await task(b, 'scenario:options'));
    const run = runOf(b, runId);
    expect(run?.startedWith.apiKeySource).toBe('labeo-sign-in');
    expect(fs.readFileSync(run!.transcriptFile, 'utf8')).toContain('456789'); // keyTail: the minted key reached the SDK
    // Usage overview: the Cursor run's counts per model; no instruction text and no key in the usage log.
    const logged = b.usageLog.list();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ runId, agentId: CURSOR_AGENT_ID, model: expect.any(String), inputTokens: 120, outputTokens: 30, cacheReadTokens: 40, cacheWriteTokens: 0 });
    expect(logged[0]!.chatTitle).toBe('scenario:options'); // the chat's title (here: from its first message, as the sidebar shows it)
    const stored = JSON.stringify(b.db.prepare('SELECT * FROM usage_log').all()).replaceAll('"chatTitle\\":\\"scenario:options', '');
    for (const content of ['scenario:options', 'key_fake', '456789']) expect(stored).not.toContain(content);
    b.close();
  });

  it('a pasted key wins over the signed-in key; with neither, the start is blocked with auth-required', async () => {
    const { a } = labeo();
    const none = runOf(a, await a.orchestrator.run(await task(a, 'scenario:simple')));
    expect(none?.state).toMatchObject({ status: 'failed', failure: { kind: 'auth-required', loginHint: 'agent.auth.addApiKey' } });
    await a.signIn.start(CURSOR_AGENT_ID);
    await a.setApiKey(CURSOR_AGENT_ID, 'key_pasted_by_user_00PASTE');
    const t = await task(a, 'scenario:options');
    const runId = await a.orchestrator.run(t);
    const run = runOf(a, runId);
    expect(run?.startedWith.apiKeySource).toBe('pasted');
    const tk = a.uow.transaction((tx) => tx.tasks.get(t as TaskId));
    const final = fs.readFileSync(run!.transcriptFile, 'utf8');
    expect(final).toContain('0PASTE'); // keyTail of the fake SDK's report: the pasted key reached the SDK
    expect(final).not.toContain('key_pasted_by_user'); // the full key never reaches the transcript
    expect(tk?.state.status).toBe('review'); // no file changes: the turn is over and the chat stays open for a follow-up
    expect(a.auth.signInInfo(CURSOR_AGENT_ID)).not.toBeNull(); // the signed-in key is kept, just not used
  });

  it('an expired signed-in key blocks runs with auth-required (sign in again), and the state shows expired', async () => {
    const { a } = labeo();
    await a.signIn.start(CURSOR_AGENT_ID);
    const info = a.auth.signInInfo(CURSOR_AGENT_ID)!;
    createAgentAuthStore(a.db).put(CURSOR_AGENT_ID, { mode: 'api-key', secret: null, signIn: { ...info, expiresAt: '2020-01-01T00:00:00.000Z' as IsoTimestamp } });
    expect(a.signIn.state(CURSOR_AGENT_ID).status).toBe('expired');
    const run = runOf(a, await a.orchestrator.run(await task(a, 'scenario:simple')));
    expect(run?.state).toMatchObject({ status: 'failed', failure: { kind: 'auth-required', loginHint: 'agent.auth.signInAgain' } });
    expect(fs.existsSync(run!.transcriptFile) ? fs.readFileSync(run!.transcriptFile, 'utf8') : '').not.toContain('cursor worker started');
  });

  it('sign out cancels the running session that uses the key, then deletes the key', async () => {
    const { a } = labeo();
    await a.signIn.start(CURSOR_AGENT_ID);
    const ref = a.auth.signInInfo(CURSOR_AGENT_ID)!.ref;
    const running = a.orchestrator.run(await task(a, 'scenario:hang'));
    await waitFor(() => a.uow.transaction((tx) => tx.runs.listNonTerminal()).some((r) => r.state.status === 'running'), 20_000);
    await new Promise((r) => setTimeout(r, 500));
    await a.signIn.signOut(CURSOR_AGENT_ID);
    const run = runOf(a, await running);
    expect(run?.state.status).toBe('cancelled');
    expect(await a.secrets.reveal(ref)).toBeNull();
    expect(a.signIn.state(CURSOR_AGENT_ID).status).toBe('idle');
  });

});
