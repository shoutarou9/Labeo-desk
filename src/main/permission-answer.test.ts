// Regression: a Claude permission prompt ("The agent asks to PowerShell: …") showed "This question can't be answered
// any more" the moment "Allow once" was clicked. Root cause: the prompt is { tool, detail } now, but the orchestrator
// still read `prompt.action.type` (1) in decisionLine() right after saving the decision — the throw aborted the run
// loop, dropped the run from the live map and skipped the cleanup, so the decision stayed "open" with nobody to
// deliver the answer to; and (2) again in answer(). These tests drive the real orchestrator, supervisor and SQLite
// with the Claude replay CLI, whose prompts arrive through the SDK's canUseTool in the current shape.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { composeHeadless } from './headless';
import { createClaudeCodeAdapter, CLAUDE_AGENT_ID } from '../adapters/claude-code';
import { REPLAY_CLI } from '../adapters/claude-code/harness.test-util';
import { SUPERVISOR, TSX_RUNNER, waitFor } from '../infra/process/test-host.test-util';
import type { TaskId } from '../core/types/primitives';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'labeo perm ')));
afterAll(async () => { for (let i = 0; i < 40; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); } } }, 30_000);
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const enc = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
let n = 0;
const dir = (label: string) => { const d = path.join(tmp, `${label}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };

async function labeo() {
  const a = composeHeadless({
    dataRoot: dir('data'), supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, graceMs: 2000, autoSchedule: true,
    adapters: () => [createClaudeCodeAdapter({ graceMs: 2000 })],
    knownExecutables: { claude: REPLAY_CLI },
  });
  await a.setApiKey(CLAUDE_AGENT_ID, 'sk-fake-replay-key-0123456789');
  await a.agentPanel.refresh(CLAUDE_AGENT_ID);
  const r = dir('repo');
  g(r, 'init', '-q', '-b', 'main');
  g(r, 'config', 'user.name', 'Test'); g(r, 'config', 'user.email', 'test@example.invalid');
  fs.writeFileSync(path.join(r, 'README.md'), '# app\n');
  g(r, 'add', '-A'); g(r, 'commit', '-q', '-m', 'init');
  const p = await a.projects.add(r);
  if (!p.ok) throw new Error('add failed');
  const start = async (instruction: string): Promise<TaskId> => {
    const t = await a.taskView.create({ projectId: p.value.id, agentId: CLAUDE_AGENT_ID, title: '', instruction, ruleSetIds: [], start: true });
    if (!t.ok) throw new Error(JSON.stringify(t.error));
    return t.value;
  };
  return { a, start };
}
type App = Awaited<ReturnType<typeof labeo>>['a'];
const detail = (a: App, id: TaskId) => { const d = a.taskView.get(id); if (!d) throw new Error('no task'); return d; };
const decisionOf = (a: App, id: TaskId) => a.uow.transaction((tx) => tx.decisions.get(detail(a, id).decisions[0]!.id as never));
const lines = (a: App, id: TaskId) => a.taskView.activity(id).map((l) => l.text);
const allowOnce = { kind: 'permission', allow: true, remember: 'once' } as const;

describe('live permission answers (Claude, canUseTool)', () => {
  it('"Allow once" right after the prompt appears runs the command', async () => {
    const { a, start } = await labeo();
    const id = await start('scenario:approval');
    expect(await waitFor(() => detail(a, id).decisions.length === 1, 20_000)).toBe(true);
    // The prompt is announced in the chat (this line used to throw and abort the run).
    expect(lines(a, id)).toContain('Asks to Bash: node -e 1.');
    const decisionId = detail(a, id).decisions[0]!.id;
    expect(await a.taskView.answer(decisionId, allowOnce)).toBe(true); // no delay at all
    await a.scheduler.idle();
    expect(lines(a, id)).toContain('Finished.');
    expect(a.uow.transaction((tx) => tx.decisions.get(decisionId as never))?.status.state).toBe('answered');
    expect(detail(a, id).task.state.status).not.toBe('failed');
    a.close();
  }, 60_000);

  it('answering after 90 seconds still works', async () => {
    const { a, start } = await labeo();
    const id = await start('scenario:approval');
    expect(await waitFor(() => detail(a, id).decisions.length === 1, 20_000)).toBe(true);
    const decisionId = detail(a, id).decisions[0]!.id;
    await new Promise((r) => setTimeout(r, 90_000));
    expect(decisionOf(a, id)?.status.state).toBe('open');
    expect(await a.taskView.answer(decisionId, allowOnce)).toBe(true);
    await a.scheduler.idle();
    expect(lines(a, id)).toContain('Finished.');
    a.close();
  }, 150_000);

  it('a request whose run has ended is closed by main and answering it returns false without throwing', async () => {
    const { a, start } = await labeo();
    const trigger = path.join(dir('trigger'), 'go');
    const id = await start(`scenario:crash-in-permission trigger=${JSON.stringify(trigger)}`);
    expect(await waitFor(() => detail(a, id).decisions.length === 1, 20_000)).toBe(true);
    const decisionId = detail(a, id).decisions[0]!.id;
    fs.writeFileSync(trigger, ''); // the agent process exits while the prompt is open
    expect(await waitFor(() => a.uow.transaction((tx) => tx.decisions.get(decisionId as never))?.status.state === 'void', 20_000)).toBe(true);
    await expect(a.taskView.answer(decisionId, allowOnce)).resolves.toBe(false);
    await a.scheduler.idle();
    a.close();
  }, 60_000);

  it('a double click resolves once: both answers report success, the agent gets one answer', async () => {
    const { a, start } = await labeo();
    const id = await start('scenario:approval');
    expect(await waitFor(() => detail(a, id).decisions.length === 1, 20_000)).toBe(true);
    const decisionId = detail(a, id).decisions[0]!.id;
    const [first, second] = await Promise.all([a.taskView.answer(decisionId, allowOnce), a.taskView.answer(decisionId, allowOnce)]);
    expect([first, second]).toEqual([true, true]);
    expect(await a.taskView.answer(decisionId, allowOnce)).toBe(true); // a late third click: still no error
    await a.scheduler.idle();
    expect(lines(a, id).filter((l) => l === 'Finished.')).toHaveLength(1);
    expect(detail(a, id).task.state.status).not.toBe('failed');
    expect(a.uow.transaction((tx) => tx.decisions.get(decisionId as never))?.status.state).toBe('answered');
    a.close();
  }, 60_000);
});
