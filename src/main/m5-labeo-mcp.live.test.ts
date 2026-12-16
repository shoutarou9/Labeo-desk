// M5 done criteria with real agents through the real Labeo MCP gateway (docs/12 M5): each real adapter calls
// labeo_report_progress and labeo_request_decision through labeo-supervisor.exe mcp-relay; progress reaches the live
// view, the decision reaches the inbox and is answered; no labeo_* call becomes an approval (contract test 11 rerun).
// Claude: LABEO_LIVE_CLAUDE=1 (ANTHROPIC_API_KEY if set, otherwise the existing CLI login; model haiku).
// Cursor: LABEO_LIVE_CURSOR=1 after scripts/cursor-sign-in.ts (the Labeo-minted key in the live data root).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { composeHeadless } from './headless';
import { createClaudeCodeAdapter, CLAUDE_AGENT_ID } from '../adapters/claude-code';
import { createCursorAdapter, CURSOR_AGENT_ID } from '../adapters/cursor-cli';
import { CURSOR_WORKER } from '../adapters/cursor-cli/paths.test-util';
import { SUPERVISOR, TSX_RUNNER, tempDir, cleanupTemp } from '../infra/process/test-host.test-util';
import type { AgentAdapter } from '../core/types/adapter';
import type { AnyDecisionRequest, DecisionAnswer } from '../core/types/decision';
import type { ActivityEntry } from '../core/types/events';
import type { AgentId, TaskId } from '../core/types/primitives';

const CLAUDE = process.env.LABEO_LIVE_CLAUDE === '1';
const CURSOR = process.env.LABEO_LIVE_CURSOR === '1';
const KEY = process.env.ANTHROPIC_API_KEY;
const LIVE_DATA = process.env.LABEO_LIVE_CURSOR_DATA ?? path.join(os.tmpdir(), 'labeo-m4-live');
afterAll(cleanupTemp);
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const enc = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
const withModel = (adapter: AgentAdapter, model: string): AgentAdapter => ({ ...adapter, start: (spec, host) => adapter.start({ ...spec, model }, host) });

function repo(): string {
  const r = fs.realpathSync.native(tempDir('labeo m5 live repo ラベオ-'));
  g(r, 'init', '-q', '-b', 'main');
  g(r, 'config', 'user.name', 'Aiko'); g(r, 'config', 'user.email', 'aiko@example.com');
  fs.writeFileSync(path.join(r, 'README.md'), '# app\n');
  g(r, 'add', '-A'); g(r, 'commit', '-q', '-m', 'init');
  return r;
}

async function labeo(agentId: AgentId, answer: (d: AnyDecisionRequest) => DecisionAnswer | null, decisionWaitMs?: number) {
  const seen: AnyDecisionRequest[] = [];
  const activity: ActivityEntry[] = [];
  let a!: ReturnType<typeof composeHeadless>;
  a = composeHeadless({
    dataRoot: agentId === CURSOR_AGENT_ID ? LIVE_DATA : fs.realpathSync.native(tempDir('labeo m5 live data-')),
    supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, graceMs: 5000, allowPendingAuthModes: true,
    adapters: (ctx) => [withModel(createClaudeCodeAdapter({ graceMs: 5000 }), 'haiku'), createCursorAdapter({ workerModule: CURSOR_WORKER })],
    ...(decisionWaitMs !== undefined ? { decisionWaitMs } : {}),
    hooks: {
      reached(point) {
        if (point !== 'awaiting-input') return;
        for (const d of a.uow.transaction((tx) => tx.decisions.listOpen())) {
          if (seen.some((s) => s.id === d.id)) continue;
          seen.push(d);
          const ans = answer(d);
          if (ans) setTimeout(() => { void a.orchestrator.answer(d.id, ans); }, 200);
        }
      },
    },
  });
  a.onActivity((e) => activity.push(e));
  if (agentId === CLAUDE_AGENT_ID) { if (KEY) await a.setApiKey(agentId, KEY); else a.useSubscriptionLogin(agentId); }
  return { a, seen, activity };
}

const greetingInstruction = (agentId: AgentId) => (agentId === CLAUDE_AGENT_ID
  ? [
    'Do these steps in order. Keep replies very short.',
    '1. Call the mcp__labeo__labeo_report_progress tool with message "starting".',
    '2. Call the mcp__labeo__labeo_request_decision tool to ask me which greeting to write, with the options {"id":"hi","label":"hi"} and {"id":"hello","label":"hello"}.',
    '3. Write the greeting I chose into greeting.txt with your file writing tool.',
    'Then reply with the single word: done',
  ]
  : [
    'Do these steps in order. Keep replies very short.',
    '1. Call the labeo_report_progress tool from the labeo MCP server with message "starting".',
    '2. Call the labeo_request_decision tool from the labeo MCP server to ask me which greeting to write, with the options {"id":"hi","label":"hi"} and {"id":"hello","label":"hello"}.',
    '3. Create the file greeting.txt containing only the greeting I chose.',
    'Then say done.',
  ]).join('\n');

async function greetingRun(agentId: AgentId) {
  const { a, seen, activity } = await labeo(agentId, (d) => (d.prompt.kind === 'choice' ? { kind: 'choice', optionId: d.prompt.options.find((o) => o.label === 'hello')?.id ?? d.prompt.options[0].id } : d.prompt.kind === 'question' ? { kind: 'question', text: 'hello' } : null));
  const p = await a.projects.add(repo());
  if (!p.ok) throw new Error('add failed');
  const t = await a.tasks.create({ projectId: p.value.id, agentId, instruction: greetingInstruction(agentId) });
  if (!t.ok) throw new Error('create failed');
  const runId = await a.orchestrator.run(t.value.id);
  const run = a.uow.transaction((tx) => tx.runs.get(runId));
  const st = a.uow.transaction((tx) => tx.tasks.get(t.value.id))?.state;
  const cs = st?.status === 'review' && st.changeSetId ? a.uow.transaction((tx) => tx.changeSets.get(st.changeSetId!)) : null;
  const ws = run ? a.uow.transaction((tx) => tx.workspaces.get(run.workspaceId)) : null;
  expect(run?.state.status).toBe('succeeded');
  // Progress reached the live view, labelled as the agent's claim.
  expect(activity.filter((e) => e.kind === 'progress' && e.source === 'labeo-mcp').map((e) => e.text)).toContain('starting');
  // The question reached the inbox through Labeo MCP and was answered there; no labeo_* call became an approval.
  expect(seen.map((d) => d.origin.kind)).toEqual(['labeo-mcp']);
  expect(a.uow.transaction((tx) => tx.decisions.get(seen[0]!.id))?.status.state).toBe('answered');
  expect(cs?.files.map((f) => (f.kind === 'renamed' ? f.to : f.path))).toContain('greeting.txt');
  expect(g(p.value.repoRoot, 'show', `${ws!.branch}:greeting.txt`).trim().toLowerCase()).toBe('hello');
  const transcript = fs.readFileSync(run!.transcriptFile, 'utf8');
  expect(transcript).toContain('labeo mcp labeo_request_decision: ok');
  expect(transcript.match(/[0-9a-f]{48}/)).toBeNull(); // the per-run token never reaches the transcript
  a.close();
}

describe.runIf(CLAUDE)('M5 with the real Claude Code CLI', () => {
  it('labeo_report_progress and labeo_request_decision through mcp-relay; answered from the inbox; the agent continues', async () => {
    await greetingRun(CLAUDE_AGENT_ID);
  });
  it('no answer before the tool timeout: the call returns pending, the turn ends as asked-user', async () => {
    const { a, seen } = await labeo(CLAUDE_AGENT_ID, () => null, 4000);
    const p = await a.projects.add(repo());
    if (!p.ok) throw new Error('add failed');
    const t = await a.tasks.create({ projectId: p.value.id, agentId: CLAUDE_AGENT_ID, instruction: 'Call the mcp__labeo__labeo_request_decision tool to ask me which colour the button should be (no options). If the answer says pending, end your turn right away with one short sentence.' });
    if (!t.ok) throw new Error('create failed');
    const runId = await a.orchestrator.run(t.value.id);
    const run = a.uow.transaction((tx) => tx.runs.get(runId));
    expect(run?.state).toMatchObject({ status: 'succeeded', result: { kind: 'asked-user', decisionId: seen[0]?.id } });
    expect(a.uow.transaction((tx) => tx.tasks.get(t.value.id as TaskId))?.state.status).toBe('needs-decision');
    expect(a.uow.transaction((tx) => tx.decisions.get(seen[0]!.id))?.origin).toEqual({ kind: 'agent-turn-ended', runId });
    a.close();
  });
});

describe.runIf(CURSOR)('M5 with the real Cursor SDK', () => {
  it('labeo_report_progress and labeo_request_decision through mcp-relay; answered from the inbox; the agent continues', async () => {
    await greetingRun(CURSOR_AGENT_ID);
  });
});
