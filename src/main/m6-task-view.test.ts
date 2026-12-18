// M6 application layer end to end at zero cost: the task view's service (queries, controls, commands, decision
// routing), the scheduler and the review service over the real supervisor, git and SQLite, with the fake agent and
// the Claude replay CLI. The UI and E2E tests sit on top of exactly these calls (through IPC).
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { composeHeadless } from './headless';
import { createFakeAdapter } from '../adapters/fake/fake-adapter';
import { createClaudeCodeAdapter, CLAUDE_AGENT_ID } from '../adapters/claude-code';
import { REPLAY_CLI } from '../adapters/claude-code/harness.test-util';
import { FAKE_AGENT, SUPERVISOR, TSX_LOADER, TSX_RUNNER, waitFor } from '../infra/process/test-host.test-util';
import type { AgentId, TaskId } from '../core/types/primitives';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'labeo m6 ラベオ ')));
afterAll(async () => { for (let i = 0; i < 40; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); } } });
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const enc = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
const FAKE = 'fake-live' as AgentId;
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
function labeo(dataRoot = dir('data'), extra: Partial<Parameters<typeof composeHeadless>[0]> = {}) {
  const a = composeHeadless({
    dataRoot, supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, graceMs: 2000, autoSchedule: true,
    adapters: (ctx) => [createFakeAdapter({ profile: 'live', graceMs: 1000 }), createClaudeCodeAdapter({ graceMs: 2000 })],
    knownExecutables: { 'fake-agent': FAKE_AGENT, claude: REPLAY_CLI },
    ...extra,
  });
  return a;
}
async function setup(a: ReturnType<typeof labeo>, agentId: AgentId = FAKE) {
  await a.setApiKey(agentId, agentId === FAKE ? 'sk-fake-m6-key-0123456789' : 'sk-fake-replay-key-0123456789');
  await a.agentPanel.refresh(agentId);
  const r = repo();
  const p = await a.projects.add(r);
  if (!p.ok) throw new Error('add failed');
  return { repo: r, projectId: p.value.id };
}
const create = async (a: ReturnType<typeof labeo>, projectId: string, instruction: string, start = true, agentId: AgentId = FAKE) => {
  const r = await a.taskView.create({ projectId: projectId as never, agentId, title: '', instruction, ruleSetIds: [], start });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
};
const detail = (a: ReturnType<typeof labeo>, id: TaskId) => { const d = a.taskView.get(id); if (!d) throw new Error('no task'); return d; };
const statusOf = (a: ReturnType<typeof labeo>, id: TaskId) => detail(a, id).task.state.status;
const enabled = (a: ReturnType<typeof labeo>, id: TaskId) => Object.entries(detail(a, id).controls).filter(([, v]) => v).map(([k]) => k).sort();

describe('M6 task view (application layer)', () => {
  it('draft → start → running → review: agents edit the project folder; checkpoints list changes; no merge', async () => {
    const a = labeo();
    const { repo: r, projectId } = await setup(a);
    const id = await create(a, projectId, 'scenario:write-files', false);
    expect(statusOf(a, id)).toBe('draft');
    expect(a.taskView.list()[0]).toMatchObject({ id, group: 'draft', agentName: 'Fake agent (live)', unread: false, needsYou: false });
    expect(enabled(a, id)).toEqual(['cancel', 'start']);
    expect(await a.taskView.start(id)).toBe(true);
    await a.scheduler.idle();
    expect(statusOf(a, id)).toBe('review');
    expect(enabled(a, id)).toEqual(['cancel', 'followUp', 'openFolder']);
    expect(a.taskView.list()[0]).toMatchObject({ group: 'waiting', unread: true });
    a.taskView.markSeen(id);
    expect(a.taskView.list()[0]?.unread).toBe(false);
    const lines = a.taskView.activity(id);
    expect(lines.map((l) => [l.kind, l.text])).toEqual(expect.arrayContaining([['status', 'Started.'], ['files', 'Editing src/feature.ts'], ['status', 'Finished.']]));
    const d = detail(a, id);
    expect(d.changeSet?.files.map((f) => (f.kind === 'renamed' ? f.to : f.path)).sort()).toEqual(['README.md', 'src/feature.ts']);
    expect(d.workspace?.path.toLowerCase()).toBe(fs.realpathSync.native(r).toLowerCase());
    expect(fs.readFileSync(path.join(r, 'src/feature.ts'), 'utf8')).toContain('feature = true');
    expect(await a.taskView.fileDiff(id, 'src/feature.ts')).toContain('+export const feature = true;');
    expect(await a.taskView.snapshotCommit(id)).toBeNull();
    expect(a.taskView.listCheckpoints(id).length).toBeGreaterThan(0);
    expect(a.taskView.folderOf(id)).toBe(d.workspace?.path);
    expect('merge' in a.taskView).toBe(false); // changes are already in the project folder: there is nothing to merge
    a.close();
  });

  it('restore turn puts files back to their pre-turn content', async () => {
    const a = labeo();
    const { repo: r, projectId } = await setup(a);
    const id = await create(a, projectId, 'scenario:write-files');
    await a.scheduler.idle();
    expect(statusOf(a, id)).toBe('review');
    const turns = a.taskView.listCheckpoints(id);
    expect(turns.length).toBeGreaterThan(0);
    const turnId = turns[0]!.turnId;
    expect(fs.existsSync(path.join(r, 'src/feature.ts'))).toBe(true);
    const restored = await a.taskView.restoreTurn(id, turnId);
    expect(restored).toMatchObject({ ok: true });
    expect(fs.existsSync(path.join(r, 'src/feature.ts'))).toBe(false);
    a.close();
  });

  it('a live approval answered from the task view; stop keeps the work (review); cancel; failed → retry; follow-up', async () => {
    const a = labeo();
    const { projectId } = await setup(a);
    // Live approval: needs-decision with the waiting run; answered from the task.
    const ap = await create(a, projectId, 'scenario:approval-with-work');
    expect(await waitFor(() => detail(a, ap).decisions.length === 1, 20_000)).toBe(true);
    expect(detail(a, ap)).toMatchObject({ summary: { group: 'needs-decision', needsYou: true } });
    expect(enabled(a, ap)).toEqual(['cancel', 'openFolder', 'stop']);
    expect(await a.taskView.answer(detail(a, ap).decisions[0]!.id, { kind: 'permission', allow: true, remember: 'once' })).toBe(true);
    await a.scheduler.idle();
    expect(statusOf(a, ap)).toBe('review');
    // Stop: the run ends now, its partial work is kept and reviewed.
    const st = await create(a, projectId, 'scenario:hang-with-tree');
    expect(await waitFor(() => detail(a, st).liveRunId !== null && a.taskView.activity(st).some((l) => l.text === 'ready'), 20_000)).toBe(true);
    expect(enabled(a, st)).toEqual(['cancel', 'openFolder', 'stop']);
    expect(await a.taskView.stop(st)).toBe(true);
    await a.scheduler.idle();
    expect(statusOf(a, st)).toBe('review');
    expect(detail(a, st).changeSet?.files.map((f) => (f.kind === 'renamed' ? f.to : f.path))).toEqual(['src/partial.ts']);
    // Cancel a running task: cancelled, its folder released.
    const ca = await create(a, projectId, 'scenario:hang-with-tree');
    expect(await waitFor(() => detail(a, ca).liveRunId !== null, 20_000)).toBe(true);
    expect(await a.taskView.cancel(ca)).toBe(true);
    await a.scheduler.idle();
    expect(statusOf(a, ca)).toBe('cancelled');
    expect(detail(a, ca).workspace?.released).toBe(true);
    // Failed → retry → runs again.
    const fa = await create(a, projectId, 'scenario:crash');
    await a.scheduler.idle();
    expect(detail(a, fa)).toMatchObject({ summary: { group: 'failed' } });
    // A failed turn in a chat with a folder keeps the composer: retry or follow up (task-controls; follow-up.unit.test).
    expect(enabled(a, fa)).toEqual(['cancel', 'followUp', 'openFolder', 'retry']);
    expect(await a.taskView.retry(fa)).toBe(true);
    await a.scheduler.idle();
    expect(detail(a, fa).runs.map((x) => x.purpose)).toEqual(['first', 'retry']);
    // Follow-up from review: a second run that continues the session.
    expect(await a.taskView.followUp(ap, 'scenario:write-files')).toBe(true);
    await a.scheduler.idle();
    const f = detail(a, ap);
    expect(f.runs.map((x) => x.purpose)).toEqual(['first', 'follow-up']);
    // The follow-up shows as the user's own message in the chat thread (not a "Continuing…" status line).
    expect(a.taskView.activity(ap).some((l) => l.kind === 'message' && l.source === 'user' && l.text === 'scenario:write-files')).toBe(true);
    // A control that is off refuses its command.
    expect(await a.taskView.retry(ap)).toBe(false);
    expect(await a.taskView.start(ap)).toBe(false);
    a.close();
  });

  it('stop is offered while the run is still preparing, before the agent process is up', async () => {
    let a: ReturnType<typeof labeo>;
    let controlsStop = false;
    let liveWasNull = false;
    let stopped = false;
    a = labeo(dir('data'), {
      hooks: {
        reached: async (point, runId) => {
          if (point !== 'before-spawn') return;
          const taskId = a.uow.transaction((tx) => tx.runs.get(runId)?.taskId);
          if (!taskId) return;
          const d = a.taskView.get(taskId);
          controlsStop = d?.controls.stop === true;
          liveWasNull = d?.liveRunId === null;
          stopped = await a.taskView.stop(taskId);
        },
      },
    });
    const { projectId } = await setup(a);
    const id = await create(a, projectId, 'scenario:write-files');
    expect(await waitFor(() => statusOf(a, id) === 'review', 20_000)).toBe(true);
    expect(controlsStop).toBe(true);
    expect(liveWasNull).toBe(true);
    expect(stopped).toBe(true);
    expect(a.taskView.activity(id).some((l) => l.source === 'agent-stream')).toBe(false);
    a.close();
  });

  it('deferred question: pending → the task waits → answering from the task view starts the resumed run, shown as "Continuing with your answer."', async () => {
    const a = labeo(dir('data'), { decisionWaitMs: 1500 });
    const { projectId } = await setup(a, CLAUDE_AGENT_ID);
    const calls = [{ tool: 'labeo_request_decision', args: { question: 'Which colour should the button be?' } }];
    const id = await create(a, projectId, `scenario:labeo-mcp calls=${JSON.stringify(calls)}`, true, CLAUDE_AGENT_ID);
    await a.scheduler.idle();
    const d = detail(a, id);
    expect(d.task.state).toMatchObject({ status: 'needs-decision', waitingRunId: null });
    expect(d.decisions).toHaveLength(1);
    expect(d.decisions[0]?.origin.kind).toBe('agent-turn-ended');
    expect(a.taskView.activity(id).map((l) => l.text)).toEqual(expect.arrayContaining(['Asks: Which colour should the button be?', 'No answer yet. Your answer will start a new run that continues from here.', 'Waiting for your answer.']));
    expect(await a.taskView.answer(d.decisions[0]!.id, { kind: 'question', text: 'green' })).toBe(true);
    await a.scheduler.idle();
    const after = detail(a, id);
    expect(after.runs.map((r) => r.purpose)).toEqual(['first', 'answer']);
    expect(a.taskView.activity(id).filter((l) => l.runId === after.runs[1]?.id).map((l) => l.text)[0]).toBe('Continuing with your answer.');
    a.close();
  });

  it('stop and cancel while the agent is blocked in labeo_request_decision: the call gets run-ended first; stop collects the run (no work yet → review, chat stays open), cancel cancels', async () => {
    const a = labeo();
    const { projectId } = await setup(a, CLAUDE_AGENT_ID);
    for (const action of ['stop', 'cancel'] as const) {
      const id = await create(a, projectId, 'scenario:e2e', true, CLAUDE_AGENT_ID);
      expect(await waitFor(() => detail(a, id).decisions.length === 1, 30_000)).toBe(true);
      expect(detail(a, id).decisions[0]?.origin.kind).toBe('labeo-mcp');
      expect(await a.taskView[action](id)).toBe(true);
      await a.scheduler.idle();
      const d = detail(a, id);
      expect(d.task.state.status).toBe(action === 'stop' ? 'review' : 'cancelled');
      expect(d.decisions).toEqual([]);
      expect(d.summary.group).toBe(action === 'stop' ? 'waiting' : 'cancelled');
      const run = a.uow.transaction((tx) => tx.runs.get(d.runs[0]!.id));
      expect(fs.readFileSync(run!.transcriptFile, 'utf8')).toContain('labeo mcp labeo_request_decision: run-ended');
    }
    a.close();
  });

  it('two tasks on two agents run in parallel; each is answered and reviewed on its own', async () => {
    const a = labeo();
    const { projectId } = await setup(a, CLAUDE_AGENT_ID);
    await a.setApiKey(FAKE, 'sk-fake-m6-key-0123456789');
    await a.agentPanel.refresh(FAKE);
    const claude = await create(a, projectId, 'scenario:e2e', true, CLAUDE_AGENT_ID);
    const fake = await create(a, projectId, 'scenario:approval-with-work');
    expect(await waitFor(() => detail(a, claude).decisions.length === 1 && detail(a, fake).decisions.length === 1, 30_000)).toBe(true);
    expect([...a.scheduler.active()].sort()).toEqual([claude, fake].sort()); // both processes are up at once
    const c = detail(a, claude).decisions[0]!;
    const hello = c.prompt.kind === 'choice' ? c.prompt.options.find((o) => o.id === 'hello')!.id : 'hello';
    expect(await a.taskView.answer(c.id, { kind: 'choice', optionId: hello })).toBe(true);
    expect(await a.taskView.answer(detail(a, fake).decisions[0]!.id, { kind: 'permission', allow: true, remember: 'once' })).toBe(true);
    // Claude Code's own default mode asks before the edit (Labeo passes no permission mode): allow it.
    expect(await waitFor(() => detail(a, claude).decisions.some((x) => x.prompt.kind === 'permission'), 30_000)).toBe(true);
    const edit = detail(a, claude).decisions.find((x) => x.prompt.kind === 'permission')!;
    expect(await a.taskView.answer(edit.id, { kind: 'permission', allow: true, remember: 'once' })).toBe(true);
    await a.scheduler.idle();
    expect([statusOf(a, claude), statusOf(a, fake)]).toEqual(['review', 'review']);
    expect(await a.taskView.fileDiff(claude, 'greeting.txt')).toContain('+hello');
    a.close();
  });

  it('a crash during a live view: on restart the run is interrupted, its live view is still there, and the recovery decision restarts it from the task view', async () => {
    const data = dir('data');
    const r = repo();
    const standin = path.join(process.cwd(), 'src', 'main', 'labeo-standin.fixture.ts');
    const p = spawn(process.execPath, ['--import', TSX_LOADER, standin, 'run', data, r, 'scenario:hang-with-tree', 'running'], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    await new Promise<void>((resolve, reject) => { p.stdout.on('data', (d: Buffer) => { out += d.toString(); if (out.includes('PAUSED')) resolve(); }); p.once('exit', () => reject(new Error(out))); });
    p.kill();
    await new Promise((x) => p.once('exit', x));
    const a = labeo(data);
    await a.recovery.recover();
    await a.setApiKey(FAKE, 'sk-fake-m6-key-0123456789');
    const t = a.taskView.list()[0]!;
    const d = detail(a, t.id);
    expect(t.group).toBe('needs-decision');
    expect(d.decisions.map((x) => x.prompt.kind)).toEqual(['recovery']);
    const lines = a.taskView.activity(t.id);
    expect(lines.map((l) => l.text)).toEqual(expect.arrayContaining(['Started.', 'ready'])); // the live view before the crash
    expect(lines.map((l) => l.seq)).toEqual(lines.map((_, i) => i + 1));
    expect(await a.taskView.answer(d.decisions[0]!.id, { kind: 'recovery', action: 'cancel-task' })).toBe(true);
    expect(statusOf(a, t.id)).toBe('cancelled');
    a.close();
  });

});
