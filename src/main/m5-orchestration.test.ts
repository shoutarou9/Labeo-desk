// M5 at zero cost: the real Labeo MCP gateway and handler behind the orchestrator, called through mcp-relay by the
// Claude replay CLI and the fake Cursor SDK (both start the relay from the endpoint exactly as the real agents do).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { composeHeadless } from './headless';
import { createClaudeCodeAdapter, CLAUDE_AGENT_ID } from '../adapters/claude-code';
import { createCursorAdapter, CURSOR_AGENT_ID } from '../adapters/cursor-cli';
import { REPLAY_CLI } from '../adapters/claude-code/harness.test-util';
import { CURSOR_FAKE_SDK, CURSOR_WORKER } from '../adapters/cursor-cli/paths.test-util';
import { SUPERVISOR, TSX_RUNNER } from '../infra/process/test-host.test-util';
import type { AnyDecisionRequest, DecisionAnswer } from '../core/types/decision';
import type { ActivityEntry } from '../core/types/events';
import type { AgentId, TaskId } from '../core/types/primitives';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'labeo m5o ラベオ ')));
const closers: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const c of closers) await c();
  for (let i = 0; i < 20; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
});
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

const AGENTS: { name: string; id: AgentId }[] = [{ name: 'claude-code (replay CLI)', id: CLAUDE_AGENT_ID }, { name: 'cursor (fake SDK)', id: CURSOR_AGENT_ID }];

function labeo(agentId: AgentId, answer: ((d: AnyDecisionRequest) => DecisionAnswer | null) | null, decisionWaitMs?: number) {
  const seen: AnyDecisionRequest[] = [];
  const activity: ActivityEntry[] = [];
  let a!: ReturnType<typeof composeHeadless>;
  a = composeHeadless({
    dataRoot: dir('data'), supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, graceMs: 2000,
    adapters: (ctx) => [createClaudeCodeAdapter({ graceMs: 2000 }), createCursorAdapter({ workerModule: CURSOR_WORKER, fakeSdkModule: CURSOR_FAKE_SDK, graceMs: 2000 })],
    knownExecutables: { claude: REPLAY_CLI },
    ...(decisionWaitMs !== undefined ? { decisionWaitMs } : {}),
    hooks: {
      reached(point) {
        if (point !== 'awaiting-input' || !answer) return;
        for (const d of a.uow.transaction((tx) => tx.decisions.listOpen())) {
          if (seen.some((s) => s.id === d.id)) continue;
          seen.push(d);
          const ans = answer(d);
          if (ans) setTimeout(() => { void a.orchestrator.answer(d.id, ans); }, 30);
        }
      },
    },
  });
  a.onActivity((e) => activity.push(e));
  closers.push(async () => { try { await a.auth.removePastedKey(CURSOR_AGENT_ID); } catch { /* closed */ } });
  return { a, seen, activity };
}
async function start(a: ReturnType<typeof composeHeadless>, agentId: AgentId, instruction: string) {
  await a.setApiKey(agentId, agentId === CURSOR_AGENT_ID ? 'key_fake_for_m5_00000001' : 'sk-fake-replay-key-0123456789');
  const p = await a.projects.add(repo());
  if (!p.ok) throw new Error('add failed');
  const t = await a.tasks.create({ projectId: p.value.id, agentId, instruction });
  if (!t.ok) throw new Error('create failed');
  return t.value.id;
}
const finalOf = (a: ReturnType<typeof composeHeadless>, runId: string) => {
  const run = a.uow.transaction((tx) => tx.runs.get(runId as never));
  return run;
};

describe.each(AGENTS)('M5 orchestration: $name', ({ id }) => {
  it('progress reaches the live view as the agent\'s claim; a decision reaches the inbox, is answered, and the agent gets the answer; no labeo_* call is an approval', async () => {
    const { a, seen, activity } = labeo(id, (d) => (d.prompt.kind === 'choice' ? { kind: 'choice', optionId: 'hello' } : null));
    const calls = [
      { tool: 'labeo_report_progress', args: { message: 'starting the greeting', step: { index: 1, total: 2 } } },
      { tool: 'labeo_request_decision', args: { question: 'Which greeting?', options: [{ id: 'hi', label: 'hi' }, { id: 'hello', label: 'hello' }], why: 'The file needs one.' } },
      { tool: 'labeo_get_rules', args: {} },
      { tool: 'labeo_get_skill', args: { name: 'nope' } },
    ];
    const taskId = await start(a, id, `scenario:labeo-mcp calls=${JSON.stringify(calls)}`);
    const runId = await a.orchestrator.run(taskId);
    const run = finalOf(a, runId);
    expect(run?.state.status).toBe('succeeded');
    // The decision came through Labeo MCP (origin labeo-mcp), not as an adapter approval (contract test 11).
    expect(seen.map((d) => d.origin.kind)).toEqual(['labeo-mcp']);
    const decision = a.uow.transaction((tx) => tx.decisions.get(seen[0]!.id));
    expect(decision?.status).toMatchObject({ state: 'answered', answer: { kind: 'choice', optionId: 'hello' } });
    expect(decision?.prompt).toMatchObject({ kind: 'choice', text: 'Which greeting?' });
    expect(decision?.explanation).toMatchObject({ why: 'The file needs one.' }); // shown as the agent's reason
    expect(activity.filter((e) => e.kind === 'progress').map(({ runId: r, kind, source, text, step }) => ({ r, kind, source, text, step }))).toEqual([{ r: runId, kind: 'progress', source: 'labeo-mcp', text: 'starting the greeting', step: { index: 1, total: 2 } }]);
    expect(a.activity.read(runId).map((e) => e.seq)).toEqual(a.activity.read(runId).map((_, i) => i + 1)); // persisted, gapless
    // What the agent got back, through the relay.
    const transcript = fs.readFileSync(run!.transcriptFile, 'utf8');
    const resultLine = transcript.split('\n').filter((l) => l.includes('"type\\":\\"result') || l.includes('\\"t\\":\\"result')).at(-1) ?? '';
    expect(resultLine).toContain('accepted');
    expect(resultLine).toMatch(/answered[^]*hello/);
    expect(resultLine).toContain(run!.startedWith.rules.hash); // labeo_get_rules: the run's own snapshot
    expect(resultLine).toContain('not-found'); // unknown skill
    expect(transcript).toContain("labeo progress (agent's claim): starting the greeting");
    const token = transcript.match(/[0-9a-f]{48}/);
    expect(token).toBeNull(); // the per-run token is never logged
    a.close();
  });

  it('no answer within the agent\'s tool timeout: the call returns pending, the turn ends as asked-user, the task waits; the answer then queues a resume run', async () => {
    const { a, seen } = labeo(id, () => null, 1500); // seen records the decision; nobody answers
    const calls = [{ tool: 'labeo_request_decision', args: { question: 'Which colour should the button be?' } }];
    const taskId = await start(a, id, `scenario:labeo-mcp calls=${JSON.stringify(calls)}`);
    const runId = await a.orchestrator.run(taskId);
    const run = finalOf(a, runId);
    expect(run?.state).toMatchObject({ status: 'succeeded', result: { kind: 'asked-user', decisionId: seen[0]?.id } });
    const task = a.uow.transaction((tx) => tx.tasks.get(taskId as TaskId));
    expect(task?.state).toMatchObject({ status: 'needs-decision', decisionId: seen[0]?.id, waitingRunId: null });
    const d = a.uow.transaction((tx) => tx.decisions.get(seen[0]!.id));
    expect(d?.origin).toEqual({ kind: 'agent-turn-ended', runId });
    expect(fs.readFileSync(run!.transcriptFile, 'utf8')).toContain('pending');
    // The answer arrives after the turn: the task is queued for a run that continues the agent's session.
    expect(await a.orchestrator.answer(seen[0]!.id, { kind: 'question', text: 'green' })).toBe(true);
    const queued = a.uow.transaction((tx) => tx.tasks.get(taskId as TaskId));
    expect(queued?.state).toMatchObject({ status: 'queued', next: { kind: 'answer', decisionId: seen[0]?.id } });
    const second = await a.orchestrator.run(taskId);
    const run2 = finalOf(a, second);
    expect(run2?.purpose).toBe('answer');
    expect(run2?.state.status).toBe('succeeded');
    expect(fs.readFileSync(run2!.transcriptFile, 'utf8')).toContain('resume'); // started as a resumed session
    a.close();
  });
});
