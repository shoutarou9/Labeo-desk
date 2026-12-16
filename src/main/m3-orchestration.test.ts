// M3 orchestration at zero cost: the real Claude adapter and SDK drive the replay CLI through the orchestrator and the
// real supervisor. Covers what the orchestrator adds in M3: the auth-mode gate, usage on the run record, and the
// project setup command.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { composeHeadless } from './headless';
import { createClaudeCodeAdapter, CLAUDE_AGENT_ID } from '../adapters/claude-code';
import { REPLAY_CLI } from '../adapters/claude-code/harness.test-util';
import { SUPERVISOR, TSX_RUNNER } from '../infra/process/test-host.test-util';
import type { AnyDecisionRequest, DecisionAnswer } from '../core/types/decision';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'labeo m3o ラベオ ')));
afterAll(async () => { for (let i = 0; i < 20; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); } } });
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
function labeo(opts: { allowPending: boolean; answer?: (d: AnyDecisionRequest) => DecisionAnswer }) {
  const seen: AnyDecisionRequest[] = [];
  let a!: ReturnType<typeof composeHeadless>;
  a = composeHeadless({
    dataRoot: dir('data'), supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, graceMs: 2000,
    adapters: (ctx) => [createClaudeCodeAdapter({ graceMs: 2000 })],
    knownExecutables: { claude: REPLAY_CLI },
    allowPendingAuthModes: opts.allowPending,
    hooks: {
      reached(point) {
        if (point !== 'awaiting-input' || !opts.answer) return;
        for (const d of a.uow.transaction((tx) => tx.decisions.listOpen())) {
          if (seen.some((s) => s.id === d.id)) continue;
          seen.push(d);
          const ans = opts.answer(d);
          setTimeout(() => { void a.orchestrator.answer(d.id, ans); }, 10);
        }
      },
    },
  });
  return { a, seen };
}

describe('M3 orchestration with the Claude adapter (replayed CLI)', () => {
  it('stable build (allowPendingAuthModes off): a signed-in CLI with no key runs with the CLI login; no key in the child env', async () => {
    for (const allowPending of [false, true]) {
      const { a } = labeo({ allowPending });
      a.useSubscriptionLogin(CLAUDE_AGENT_ID);
      const p = await a.projects.add(repo());
      if (!p.ok) throw new Error('add failed');
      const t = await a.tasks.create({ projectId: p.value.id, agentId: CLAUDE_AGENT_ID, instruction: 'scenario:simple' });
      if (!t.ok) throw new Error('create failed');
      const runId = await a.orchestrator.run(t.value.id);
      const run = a.uow.transaction((tx) => tx.runs.get(runId));
      expect(run?.startedWith.authMode).toBe('subscription-login');
      expect(run?.state.status).toBe('succeeded');
      const usage = run?.state.status === 'succeeded' ? run.state.usage : null;
      expect(usage?.inputTokens).toBeGreaterThan(0);
      expect(usage?.costUsd).toBeNull(); // the CLI reports a cost, but it only means something on API-key billing
      expect(run?.startedWith.apiKeySource).toBeNull();
      // The host logs the child's env NAMES (never values) at spawn: no credential variable reached the CLI.
      const transcript = fs.readFileSync(run!.transcriptFile, 'utf8');
      const envLines = transcript.split('\n').filter((l) => l.includes('env names:'));
      expect(envLines.length).toBeGreaterThan(0);
      for (const l of envLines) for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']) expect(l).not.toContain(k);
      if (process.env.USERPROFILE) expect(envLines.some((l) => l.includes('USERPROFILE'))).toBe(true);
      // Usage overview: one row per model from the SDK's `modelUsage`, with its estimated cost; counts and ids only.
      const logged = a.usageLog.list();
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({ runId, chatId: t.value.id, agentId: CLAUDE_AGENT_ID, model: expect.any(String) });
      expect(logged[0]!.inputTokens + logged[0]!.outputTokens).toBeGreaterThan(0);
      expect(logged[0]!.estCostUsd).toBeGreaterThan(0);
      // The chat title is the one text field (what the sidebar shows); no agent message or result text is stored.
      expect(logged[0]!.chatTitle).toBe(a.uow.transaction((tx) => tx.tasks.get(t.value.id))!.title);
      const stored = JSON.stringify(a.db.prepare('SELECT * FROM usage_log').all()).replaceAll(JSON.stringify(logged[0]!.chatTitle).slice(1, -1), '');
      for (const content of ['scenario:simple', 'hello', '"done"']) expect(stored).not.toContain(content);
      a.close();
    }
  });


  it('the project setup command runs once, without a shell, in the new worktree; shell operators and failures stop the start', async () => {
    const cases: [string, 'ok' | 'refused' | 'failed'][] = [
      ['node -e "require(\'fs\').writeFileSync(\'setup-ran.txt\', process.cwd())"', 'ok'],
      ['node -e 1 && del /q *', 'refused'],
      ['node -e "process.exit(4)"', 'failed'],
    ];
    for (const [command, expected] of cases) {
      const { a } = labeo({ allowPending: false });
      await a.setApiKey(CLAUDE_AGENT_ID, 'sk-fake-replay-key-0123456789');
      const p = await a.projects.add(repo());
      if (!p.ok) throw new Error('add failed');
      a.uow.transaction((tx) => { const pr = tx.projects.get(p.value.id); if (pr) tx.projects.put({ ...pr, workspaceSetup: { ...pr.workspaceSetup, setupCommand: command } }, tx.projects.revisionOf(p.value.id)); });
      const t = await a.tasks.create({ projectId: p.value.id, agentId: CLAUDE_AGENT_ID, instruction: 'scenario:simple' });
      if (!t.ok) throw new Error('create failed');
      const runId = await a.orchestrator.run(t.value.id);
      const run = a.uow.transaction((tx) => tx.runs.get(runId));
      const ws = a.uow.transaction((tx) => tx.workspaces.get(run!.workspaceId));
      if (expected === 'ok') {
        expect(run?.state.status).toBe('succeeded');
        expect(fs.readFileSync(path.join(ws!.path, 'setup-ran.txt'), 'utf8')).toBe(ws!.path);
      } else {
        expect(run?.state).toMatchObject({ status: 'failed', failure: { kind: 'workspace-error', stage: 'setup' } });
        const message = run?.state.status === 'failed' && run.state.failure.kind === 'workspace-error' ? run.state.failure.message : '';
        expect(message).toMatch(expected === 'refused' ? /no shell operators/ : /exited with 4/);
      }
      a.close();
    }
  });

});
