// M2 done criteria end to end: a scripted fake agent edits the project folder through the real supervisor; Labeo is
// killed in each run state and recovers (docs/12 M2; worktrees and merges were replaced by direct edits + checkpoints).
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { composeHeadless } from './headless';
import { createFakeAdapter } from '../adapters/fake/fake-adapter';
import { FAKE_AGENT, SUPERVISOR, TSX_LOADER, TSX_RUNNER, marker, processesWith, waitFor } from '../infra/process/test-host.test-util';
import type { AgentId, TaskId } from '../core/types/primitives';
import type { RunPoint } from '../app/orchestrator/run-orchestrator';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo m2 ラベオ '));
afterAll(async () => { for (let i = 0; i < 20; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); } } });
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const enc = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
const agentId = 'fake-live' as AgentId;
const KEY = 'sk-fake-orchestrator-key-0123456789';
let n = 0;

function repo(): string {
  const r = path.join(tmp, `repo-${++n}`);
  fs.mkdirSync(r);
  g(r, 'init', '-q', '-b', 'main');
  g(r, 'config', 'user.name', 'Aiko'); g(r, 'config', 'user.email', 'aiko@example.com');
  fs.writeFileSync(path.join(r, 'README.md'), '# app\n');
  g(r, 'add', '-A'); g(r, 'commit', '-q', '-m', 'init');
  return r;
}
function app(dataRoot: string, hooks?: Parameters<typeof composeHeadless>[0]['hooks']) {
  return composeHeadless({ dataRoot, supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, adapters: [createFakeAdapter({ profile: 'live', graceMs: 1000 })], knownExecutables: { 'fake-agent': FAKE_AGENT }, graceMs: 2000, ...(hooks ? { hooks } : {}) });
}

describe('orchestrator with the real supervisor (in-process)', () => {
  it('runs a fake agent in the project folder: checkpoint, diff, ChangeSet, task → review; the key never reaches the transcript', async () => {
    const data = path.join(tmp, `data-${++n}`);
    const a = app(data);
    await a.setApiKey(agentId, KEY);
    const r = repo();
    const p = await a.projects.add(r);
    if (!p.ok) throw new Error('add failed');
    const t = await a.tasks.create({ projectId: p.value.id, agentId, instruction: 'scenario:write-files' });
    if (!t.ok) throw new Error('create failed');
    const runId = await a.orchestrator.run(t.value.id);
    const task = a.uow.transaction((tx) => tx.tasks.get(t.value.id));
    const run = a.uow.transaction((tx) => tx.runs.get(runId));
    expect(task?.state.status).toBe('review');
    expect(run?.state.status).toBe('succeeded');
    const st = task?.state;
    const cs = st?.status === 'review' && st.changeSetId ? a.uow.transaction((tx) => tx.changeSets.get(st.changeSetId!)) : null;
    expect(cs?.files.map((f) => (f.kind === 'renamed' ? f.to : f.path)).sort()).toEqual(['README.md', 'src/feature.ts']);
    expect(cs?.summary.oneLine).toBe('Added a feature flag.');
    const ws = a.uow.transaction((tx) => tx.workspaces.get(run!.workspaceId));
    // Direct edits: the agent works in the project folder itself, and the run's turn is a checkpoint, not a commit.
    expect(ws?.path.toLowerCase()).toBe(fs.realpathSync.native(r).toLowerCase());
    expect(fs.readFileSync(path.join(r, 'src', 'feature.ts'), 'utf8')).toContain('feature = true');
    expect(cs?.to.startsWith('ckpt:')).toBe(true);
    expect(g(r, 'log', '--format=%s')).toBe('init'); // Labeo never commits
    expect(fs.readFileSync(run!.transcriptFile, 'utf8')).not.toContain(KEY);
    const events = a.outbox.readAfter(0, 1000).map((e) => e.event.type);
    expect(events).toEqual(expect.arrayContaining(['project.added', 'task.created', 'run.transitioned', 'task.transitioned', 'changeset.created']));
    a.close();
  });

  it('live approval: run → awaiting-input → answer → the same process continues', async () => {
    const data = path.join(tmp, `data-${++n}`);
    let a: ReturnType<typeof app>;
    a = app(data, {
      reached: async (point) => {
        if (point !== 'awaiting-input') return;
        const d = a.uow.transaction((tx) => tx.decisions.listOpen())[0];
        if (d) setTimeout(() => { void a.orchestrator.answer(d.id, { kind: 'permission', allow: true, remember: 'once' }); }, 50);
      },
    });
    await a.setApiKey(agentId, KEY);
    const p = await a.projects.add(repo());
    if (!p.ok) throw new Error('add failed');
    const t = await a.tasks.create({ projectId: p.value.id, agentId, instruction: 'scenario:approval' });
    if (!t.ok) throw new Error('create failed');
    const runId = await a.orchestrator.run(t.value.id);
    expect(a.uow.transaction((tx) => tx.runs.get(runId))?.state.status).toBe('succeeded');
    // No file changes: the turn still ends in review (the chat stays open for a follow-up), with no ChangeSet.
    const after = a.uow.transaction((tx) => tx.tasks.get(t.value.id))?.state;
    expect(after?.status).toBe('review');
    expect(after?.status === 'review' ? after.changeSetId : 'n/a').toBeUndefined();
    const statuses = a.outbox.readAfter(0, 1000).filter((e) => e.event.type === 'run.transitioned').map((e) => (e.event as { to: { status: string } }).to.status);
    expect(statuses).toEqual(['preparing', 'running', 'awaiting-input', 'running', 'collecting', 'succeeded']);
    a.close();
  });

  it('no API key → the start is blocked with auth-required, nothing is spawned', async () => {
    const a = app(path.join(tmp, `data-${++n}`));
    const p = await a.projects.add(repo());
    if (!p.ok) throw new Error('add failed');
    const t = await a.tasks.create({ projectId: p.value.id, agentId, instruction: 'scenario:simple' });
    if (!t.ok) throw new Error('create failed');
    await a.orchestrator.run(t.value.id);
    const task = a.uow.transaction((tx) => tx.tasks.get(t.value.id));
    expect(task?.state.status === 'failed' && task.state.failure.kind).toBe('auth-required');
    a.close();
  });

});

/** Starts the stand-in, waits until it paused at `point`, then kills it (TerminateProcess). */
async function killAt(data: string, repoDir: string, instruction: string, point: RunPoint): Promise<string> {
  const standin = path.join(process.cwd(), 'src', 'main', 'labeo-standin.fixture.ts');
  const p = spawn(process.execPath, ['--import', TSX_LOADER, standin, 'run', data, repoDir, instruction, point], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  await new Promise<void>((resolve, reject) => {
    p.stdout.on('data', (d: Buffer) => { out += d.toString(); if (out.includes('PAUSED')) resolve(); });
    p.once('exit', () => reject(new Error(`stand-in exited early:\n${out}`)));
  });
  p.kill();
  await new Promise((r) => p.once('exit', r));
  return out;
}
function recover(data: string, auto = false) {
  const standin = path.join(process.cwd(), 'src', 'main', 'labeo-standin.fixture.ts');
  const out = execFileSync(process.execPath, ['--import', TSX_LOADER, standin, 'recover', data, auto ? 'auto' : ''], { encoding: 'utf8' });
  const line = out.split('\n').find((l) => l.startsWith('RECOVERED '));
  return JSON.parse((line ?? '').slice('RECOVERED '.length)) as {
    report: { interrupted: string[]; snapshots: { runId: string; changed: boolean }[] };
    tasks: { id: TaskId; status: string; next: string | null }[]; runs: { status: string; lastActive: string }[]; decisions: { kind: string; origin: string }[];
  };
}

describe('crash recovery: Labeo is killed in each run state (M2 done criterion)', () => {
  const cases: Array<{ point: RunPoint; scenario: string; lastActive: string; partial: string | null }> = [
    { point: 'before-spawn', scenario: 'hang-with-tree', lastActive: 'preparing', partial: null },
    { point: 'running', scenario: 'hang-with-tree', lastActive: 'running', partial: 'src/partial.ts' },
    { point: 'awaiting-input', scenario: 'approval-with-work', lastActive: 'awaiting-input', partial: 'src/partial.ts' },
    { point: 'collecting', scenario: 'write-files', lastActive: 'collecting', partial: 'src/feature.ts' },
  ];
  it.each(cases)('killed while $point: no agent process survives; on restart the run is interrupted and partial work is snapshotted', async ({ point, scenario, lastActive, partial }) => {
    const data = path.join(tmp, `data-${++n}`);
    const r = repo();
    const m = marker('k');
    await killAt(data, r, `scenario:${scenario} marker=${m}`, point);
    expect(await waitFor(() => processesWith(m).length === 0, 15_000)).toBe(true);
    const rec = recover(data);
    expect(rec.runs).toEqual([{ id: expect.any(String), status: 'interrupted', lastActive }]);
    expect(rec.tasks[0]?.status).toBe('needs-decision');
    expect(rec.decisions).toEqual([{ kind: 'recovery', origin: 'system' }]); // the agent's live approval was voided
    if (partial) {
      // The interrupted run's checkpoint turn is found on disk after the restart and reports the partial work,
      // which stays in the project folder (nothing is committed or rolled back).
      expect(rec.report.snapshots[0]?.changed).toBe(true);
      expect(fs.existsSync(path.join(r, ...partial.split('/')))).toBe(true);
      expect(g(r, 'log', '--format=%s')).toBe('init');
    } else {
      expect(rec.report.snapshots[0]?.changed ?? false).toBe(false);
    }
  });

  it('auto-resume policy: an interrupted run with a session id is re-queued as a recover run', async () => {
    const data = path.join(tmp, `data-${++n}`);
    const m = marker('ar');
    await killAt(data, repo(), `scenario:hang-with-tree marker=${m}`, 'running');
    expect(await waitFor(() => processesWith(m).length === 0, 15_000)).toBe(true);
    const rec = recover(data, true);
    expect(rec.tasks[0]).toMatchObject({ status: 'queued', next: 'recover' });
    expect(rec.decisions).toEqual([]);
  });
});
