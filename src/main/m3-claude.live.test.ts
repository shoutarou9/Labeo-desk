// M3 done criteria end to end through the orchestrator with the real Claude Code CLI (docs/12 M3).
// Opt-in: LABEO_LIVE_CLAUDE=1. ANTHROPIC_API_KEY is used only if already set; otherwise the user's existing `claude`
// login (subscription mode, behind allowPendingAuthModes). Model: the CLI's `haiku` alias via the task's agent default.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { composeHeadless } from './headless';
import { createClaudeCodeAdapter, CLAUDE_AGENT_ID } from '../adapters/claude-code';
import { SUPERVISOR, TSX_RUNNER } from '../infra/process/test-host.test-util';
import type { AnyDecisionRequest, DecisionAnswer } from '../core/types/decision';
import type { AbsolutePath, IsoTimestamp, TaskId } from '../core/types/primitives';
import { SHELL_TOOLS } from '../adapters/claude-code/paths';

const LIVE = process.env.LABEO_LIVE_CLAUDE === '1';
const KEY = process.env.ANTHROPIC_API_KEY;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo m3 ラベオ '));
afterAll(async () => { for (let i = 0; i < 20; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); } } });
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const enc = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
const real = (p: string) => fs.realpathSync.native(p);
let n = 0;
const dir = (label: string) => { const d = path.join(tmp, `${label}-${++n}`); fs.mkdirSync(d, { recursive: true }); return real(d); };

function repo(): string {
  const r = dir('repo');
  g(r, 'init', '-q', '-b', 'main');
  g(r, 'config', 'user.name', 'Aiko'); g(r, 'config', 'user.email', 'aiko@example.com');
  fs.writeFileSync(path.join(r, 'README.md'), '# app\n');
  g(r, 'add', '-A'); g(r, 'commit', '-q', '-m', 'init');
  return r;
}

/** A headless Labeo with the real Claude adapter (model haiku), answering decisions with `answer`. */
async function labeo(answer: (d: AnyDecisionRequest) => DecisionAnswer) {
  const seen: AnyDecisionRequest[] = [];
  let a!: ReturnType<typeof composeHeadless>;
  a = composeHeadless({
    dataRoot: dir('data'), supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, graceMs: 4000,
    adapters: (ctx) => [withModel(createClaudeCodeAdapter({ graceMs: 4000 }), 'haiku')],
    allowPendingAuthModes: true,
    hooks: {
      reached(point) {
        if (point !== 'awaiting-input') return;
        for (const d of a.uow.transaction((tx) => tx.decisions.listOpen())) {
          if (seen.some((s) => s.id === d.id)) continue;
          seen.push(d);
          setTimeout(() => { void a.orchestrator.answer(d.id, answer(d)); }, 20);
        }
      },
    },
  });
  if (KEY) await a.setApiKey(CLAUDE_AGENT_ID, KEY); else a.useSubscriptionLogin(CLAUDE_AGENT_ID);
  return { a, seen };
}
/** Pins the model for these tests (the run's model override arrives with M6 task settings). */
function withModel(adapter: ReturnType<typeof createClaudeCodeAdapter>, model: string): typeof adapter {
  return { ...adapter, start: (spec, host) => adapter.start({ ...spec, model }, host) };
}

describe.runIf(LIVE)('M3 done criteria with the real Claude Code CLI', () => {
  it('a real task runs end to end: a structured question and an approval answered, changes snapshotted, usage recorded', async () => {
    const { a, seen } = await labeo((d) => (d.prompt.kind === 'choice' ? { kind: 'choice', optionId: d.prompt.options.find((o) => o.label === 'hello')?.id ?? '0' } : { kind: 'permission', allow: true, remember: 'once' }));
    const r = repo();
    const p = await a.projects.add(r);
    if (!p.ok) throw new Error('add failed');
    const t = await a.tasks.create({
      projectId: p.value.id, agentId: CLAUDE_AGENT_ID, instruction: [
        'Do these steps in order. Keep every reply very short.',
        '1. Use the AskUserQuestion tool to ask me which greeting to use, with the two options "hi" and "hello".',
        '2. Write the greeting I chose into greeting.txt with your file writing tool.',
        '3. Run node -e "console.log(6*7)" with your shell tool.',
        '4. Run git status with your shell tool.',
        'Then reply with one short sentence saying what you did.',
      ].join('\n'),
    });
    if (!t.ok) throw new Error('create failed');
    const runId = await a.orchestrator.run(t.value.id);
    const task = a.uow.transaction((tx) => tx.tasks.get(t.value.id as TaskId));
    const run = a.uow.transaction((tx) => tx.runs.get(runId));
    expect(task?.state.status).toBe('review');
    expect(run?.state.status).toBe('succeeded');
    expect(run?.startedWith.authMode).toBe(KEY ? 'api-key' : 'subscription-login');
    const st = task?.state;
    const cs = st?.status === 'review' && st.changeSetId ? a.uow.transaction((tx) => tx.changeSets.get(st.changeSetId!)) : null;
    expect(cs?.files.map((f) => (f.kind === 'renamed' ? f.to : f.path))).toContain('greeting.txt');
    const ws = a.uow.transaction((tx) => tx.workspaces.get(run!.workspaceId));
    expect(g(r, 'show', `${ws!.branch}:greeting.txt`).trim()).toBe('hello');
    expect(g(r, 'status', '--porcelain')).toBe(''); // the user's checkout is untouched
    const usage = run?.state.status === 'succeeded' ? run.state.usage : null;
    expect(usage?.inputTokens).toBeGreaterThan(0);
    expect(usage?.outputTokens).toBeGreaterThan(0);
    if (KEY) expect(usage?.costUsd).toBeGreaterThan(0); else expect(usage?.costUsd).toBeNull(); // cost only means something on API-key billing
    expect(seen.map((d) => (d.prompt.kind === 'permission' ? (SHELL_TOOLS.has(d.prompt.tool) ? 'run-command' : d.prompt.tool) : d.prompt.kind))).toEqual(['choice', 'run-command']); // git status: auto-allowed by the CLI (D6)
    const answered = a.uow.transaction((tx) => seen.map((d) => tx.decisions.get(d.id)?.status.state));
    expect(answered).toEqual(['answered', 'answered']);
    const transcript = fs.readFileSync(run!.transcriptFile, 'utf8');
    expect(transcript).toContain('git status'); // read-only commands that never asked are still on record (D6)
    expect(transcript).toContain('omitted by Labeo');
    expect(transcript).not.toMatch(/[A-Za-z0-9._%+-]+@(?!example\.com)[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
    if (KEY) expect(transcript).not.toContain(KEY);
    a.close();
  });

});
