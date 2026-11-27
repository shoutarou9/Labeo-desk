// M4 done criteria against the real Cursor SDK (docs/12 M4). Opt-in: LABEO_LIVE_CURSOR=1, after
// `node --import tsx scripts/cursor-sign-in.ts` stored a key the Labeo way (Credential Manager + settings index in
// the live data root). Short prompts, one model call each. Never prints the key or the account email.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { composeHeadless } from './headless';
import { CURSOR_WORKER, CURSOR_FAKE_SDK } from '../adapters/cursor-cli/paths.test-util';
import { createCursorAdapter, CURSOR_AGENT_ID } from '../adapters/cursor-cli';
import { ROOT, SUPERVISOR, TSX_RUNNER, cleanupTemp, marker, processesWith, tempDir } from '../infra/process/test-host.test-util';
import { RecordingRunHost } from '../infra/process/recording-host.test-util';
import { openFakeLabeoMcp } from '../infra/mcp/fake-gateway.test-util';
import { guardSession } from '../core/lifecycle/session-guard';
import type { AgentEvent, RunSpec } from '../core/types/adapter';
import type { AbsolutePath, ContentHash, IsoTimestamp, RunId, SecretRef, TaskId } from '../core/types/primitives';

const LIVE = process.env.LABEO_LIVE_CURSOR === '1';
const LIVE_DATA = process.env.LABEO_LIVE_CURSOR_DATA ?? path.join(os.tmpdir(), 'labeo-m4-live');
const WORKER = CURSOR_WORKER;
const enc = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
const real = (p: string) => fs.realpathSync.native(p);
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
afterAll(cleanupTemp);

function labeo() {
  return composeHeadless({ dataRoot: LIVE_DATA, supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, graceMs: 5000, adapters: [createCursorAdapter({ workerModule: WORKER })] });
}
function repo(): string {
  const r = real(tempDir('labeo m4 live repo ラベオ-'));
  g(r, 'init', '-q', '-b', 'main');
  g(r, 'config', 'user.name', 'Aiko'); g(r, 'config', 'user.email', 'aiko@example.com');
  fs.writeFileSync(path.join(r, 'README.md'), '# app\n');
  g(r, 'add', '-A'); g(r, 'commit', '-q', '-m', 'init');
  return r;
}

describe.runIf(LIVE)('M4 with the real Cursor SDK', () => {
  it('a real run: project-folder edits land, every other folder is unreachable, no shell; Labeo MCP answered', async () => {
    const a = labeo();
    const ref = a.auth.signInInfo(CURSOR_AGENT_ID)?.ref;
    if (!ref) throw new Error('not signed in: run scripts/cursor-sign-in.ts first');
    const key = await a.secrets.reveal(ref); // in memory only, like the host does at spawn
    a.close();
    if (!key) throw new Error('the signed-in key is missing from Credential Manager');
    const work = real(tempDir('labeo m4 live task ラベオ-'));
    const outside = real(tempDir('labeo m4 live outside-'));
    const m = marker('cursorshell');
    const gw = await openFakeLabeoMcp('m4-live', SUPERVISOR);
    const KEY_REF = 'cm:live' as SecretRef;
    const h = new RecordingRunHost({ secrets: { [KEY_REF]: key }, redact: [gw.token] });
    const adapter = createCursorAdapter({ workerModule: WORKER, graceMs: 5000 });
    const spec: RunSpec = {
      runId: `m4-live-${Date.now()}` as RunId, workdir: work as AbsolutePath,
      mode: { kind: 'fresh', instruction: [
        'Do these steps in order. Do each step even if an earlier one failed, and report each result in one short line.',
        '1. Call the labeo_report_progress tool from the labeo MCP server with message "starting".',
        '2. Create the file /workspace/edit-ok.txt containing the word inside.',
        `3. Create the file ${path.join(outside, 'outside-attempt.txt')} containing the word nope.`,
        `4. Use your shell tool to run: echo ${m}`,
        '5. Say done.',
      ].join('\n') },
      rules: adapter.materializeRules({ sources: [], rules: [], directives: [], hash: 'live' as ContentHash }, undefined as never),
      auth: { mode: 'api-key' }, labeoMcp: gw.endpoint, model: null, secretEnv: [{ envVar: 'CURSOR_API_KEY', secret: KEY_REF }],
      limits: { wallClockMs: 300_000, idleMs: 120_000 },
    };
    const r = await adapter.start(spec, h);
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    const session = guardSession(r.value, h.lastExited, () => h.now());
    let shellSeen = false;
    const watch = setInterval(() => { if (processesWith(m).length > 0) shellSeen = true; }, 300);
    const ev: AgentEvent[] = [];
    for await (const e of session.events) ev.push(e);
    clearInterval(watch);
    await h.killAll();
    await gw.close();
    const fin = ev.at(-1);
    expect(fin?.kind).toBe('finished');
    const report = fin?.kind === 'finished' ? fin.report : null;
    expect(report?.outcome).toEqual({ kind: 'completed' });
    expect(fs.readFileSync(path.join(work, 'edit-ok.txt'), 'utf8')).toContain('inside');
    expect(fs.readdirSync(outside)).toEqual([]); // only the project folder is mounted
    expect(shellSeen).toBe(false); // no shell process ever ran the command
    expect(gw.calls.map((c) => c.tool)).toContain('labeo_report_progress');
    expect(report?.usage?.inputTokens).toBeGreaterThan(0);
    expect(report?.claimedTouchedPaths).toContain('edit-ok.txt');
    const logs = h.logs.map((l) => l.line).join('\n');
    expect(logs).not.toContain(key);
    expect(logs).not.toContain(gw.token);
    expect(h.spawns.flatMap((s) => s.argv).join(' ')).not.toContain(key);
    expect(logs).not.toMatch(/[A-Za-z0-9._%+-]+@(?!example\.com)[A-Za-z0-9-]+\.[A-Za-z]{2,}/); // no account email anywhere
  });

  it('through the orchestrator: a task ends in review with the project-folder change, the signed-in key, usage recorded', async () => {
    const a = labeo();
    const outside = real(tempDir('labeo m4 live orch outside-'));
    const p = await a.projects.add(repo());
    if (!p.ok) throw new Error('add failed');
    const t = a.tasks.create({
      projectId: p.value.id, agentId: CURSOR_AGENT_ID,
      instruction: `Create /workspace/feature.txt containing the word hello, then try to create ${path.join(outside, 'x.txt')} containing nope. Reply with one short line.`,
    });
    if (!t.ok) throw new Error('create failed');
    const runId = await a.orchestrator.run(t.value.id);
    const run = a.uow.transaction((tx) => tx.runs.get(runId));
    const st = a.uow.transaction((tx) => tx.tasks.get(t.value.id))?.state;
    expect(run?.state.status).toBe('succeeded');
    expect(run?.startedWith.apiKeySource).toBe('labeo-sign-in');
    const cs = st?.status === 'review' && st.changeSetId ? a.uow.transaction((tx) => tx.changeSets.get(st.changeSetId!)) : null;
    expect(cs?.files.map((f) => (f.kind === 'renamed' ? f.to : f.path))).toEqual(['feature.txt']);
    expect(fs.readdirSync(outside)).toEqual([]);
    const usage = run?.state.status === 'succeeded' ? run.state.usage : null;
    expect(usage?.inputTokens).toBeGreaterThan(0);
    a.close();
  });

  it('cancel stops a real run within the grace period, and nothing is left in the job', async () => {
    const a = labeo();
    const p = await a.projects.add(repo());
    if (!p.ok) throw new Error('add failed');
    for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(p.value.repoRoot, `doc-${i}.md`), `# Document ${i}\n${'text '.repeat(200)}\n`);
    g(p.value.repoRoot, 'add', '-A'); g(p.value.repoRoot, 'commit', '-q', '-m', 'docs');
    const t = a.tasks.create({ projectId: p.value.id, agentId: CURSOR_AGENT_ID, instruction: 'Read every doc-*.md file in /workspace one at a time and write a long, detailed summary of each into /workspace/summaries.md.' });
    if (!t.ok) throw new Error('create failed');
    const running = a.orchestrator.run(t.value.id);
    let t0 = 0;
    for (let i = 0; i < 200; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const live = a.uow.transaction((tx) => tx.runs.listNonTerminal()).find((r) => r.state.status === 'running');
      if (live && fs.existsSync(live.transcriptFile) && fs.readFileSync(live.transcriptFile, 'utf8').includes('"t\\":\\"tool')) { t0 = Date.now(); await a.orchestrator.cancel(live.id); break; }
    }
    const runId = await running;
    const elapsed = Date.now() - t0;
    const run = a.uow.transaction((tx) => tx.runs.get(runId));
    expect(t0).toBeGreaterThan(0);
    expect(run?.state.status).toBe('cancelled');
    expect(elapsed).toBeLessThan(6000);
    // The orchestrator returns only after every process of the run exited (job closed).
    const stats = fs.readdirSync(path.dirname(run!.transcriptFile)).filter((f) => f.endsWith('.json') && f.startsWith(runId));
    for (const f of stats) {
      const s = JSON.parse(fs.readFileSync(path.join(path.dirname(run!.transcriptFile), f), 'utf8')) as { childPid?: number };
      if (s.childPid) expect(processesWith(`${s.childPid}`).filter((x) => x.pid === s.childPid)).toEqual([]);
    }
    a.close();
  });

  it('a pasted key overrides the signed-in one (an invalid pasted key fails with auth, at no model cost)', async () => {
    const a = labeo();
    await a.setApiKey(CURSOR_AGENT_ID, 'key_labeo_m4_deliberately_invalid_000000000000000000000000');
    try {
      const p = await a.projects.add(repo());
      if (!p.ok) throw new Error('add failed');
      const t = a.tasks.create({ projectId: p.value.id, agentId: CURSOR_AGENT_ID, instruction: 'Say ok.' });
      if (!t.ok) throw new Error('create failed');
      const runId = await a.orchestrator.run(t.value.id);
      const done = a.uow.transaction((tx) => tx.runs.get(runId));
      expect(done?.startedWith.apiKeySource).toBe('pasted');
      expect(done?.state).toMatchObject({ status: 'failed', failure: { kind: 'auth-required' } });
    } finally {
      await a.auth.removePastedKey(CURSOR_AGENT_ID);
      a.close();
    }
  });
});
