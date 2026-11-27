// M6 with real agents, opt-in and short: the task view's own calls (create → live view → answer the decision from the
// task → review → diff; the change is already in the project folder), the same path the UI takes through IPC.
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
import { SUPERVISOR, TSX_RUNNER, tempDir, cleanupTemp, waitFor } from '../infra/process/test-host.test-util';
import type { AgentAdapter } from '../core/types/adapter';
import type { AgentId } from '../core/types/primitives';

const CLAUDE = process.env.LABEO_LIVE_CLAUDE === '1';
const CURSOR = process.env.LABEO_LIVE_CURSOR === '1';
const KEY = process.env.ANTHROPIC_API_KEY;
const LIVE_DATA = process.env.LABEO_LIVE_CURSOR_DATA ?? path.join(os.tmpdir(), 'labeo-m4-live');
afterAll(cleanupTemp);
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const enc = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
const withModel = (adapter: AgentAdapter, model: string): AgentAdapter => ({ ...adapter, start: (spec, host) => adapter.start({ ...spec, model }, host) });

const INSTRUCTION: Record<string, string> = {
  [CLAUDE_AGENT_ID]: [
    'Do these steps in order. Keep replies very short.',
    '1. Call the mcp__labeo__labeo_report_progress tool with message "starting".',
    '2. Call the mcp__labeo__labeo_request_decision tool to ask me which greeting to write, with the options {"id":"hi","label":"hi"} and {"id":"hello","label":"hello"}.',
    '3. Write the greeting I chose into greeting.txt with your file writing tool.',
    'Then reply with the single word: done',
  ].join('\n'),
  [CURSOR_AGENT_ID]: [
    'Do these steps in order. Keep replies very short.',
    '1. Call the labeo_report_progress tool from the labeo MCP server with message "starting".',
    '2. Call the labeo_request_decision tool from the labeo MCP server to ask me which greeting to write, with the options {"id":"hi","label":"hi"} and {"id":"hello","label":"hello"}.',
    '3. Create the file /workspace/greeting.txt containing only the greeting I chose.',
    'Then say done.',
  ].join('\n'),
};

async function taskViewRun(agentId: AgentId) {
  const a = composeHeadless({
    dataRoot: agentId === CURSOR_AGENT_ID ? LIVE_DATA : fs.realpathSync.native(tempDir('labeo m6 live data-')),
    supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, graceMs: 5000, allowPendingAuthModes: true, autoSchedule: true,
    adapters: (ctx) => [withModel(createClaudeCodeAdapter({ graceMs: 5000 }), 'haiku'), createCursorAdapter({ workerModule: CURSOR_WORKER })],
  });
  try {
    if (agentId === CLAUDE_AGENT_ID) { if (KEY) await a.setApiKey(agentId, KEY); else a.useSubscriptionLogin(agentId); }
    await a.agentPanel.refresh(agentId);
    const r = fs.realpathSync.native(tempDir('labeo m6 live repo ラベオ-'));
    g(r, 'init', '-q', '-b', 'main'); g(r, 'config', 'user.name', 'Aiko'); g(r, 'config', 'user.email', 'aiko@example.com');
    fs.writeFileSync(path.join(r, 'README.md'), '# app\n'); g(r, 'add', '-A'); g(r, 'commit', '-q', '-m', 'init');
    const p = await a.projects.add(r);
    if (!p.ok) throw new Error('add failed');
    const created = a.taskView.create({ projectId: p.value.id, agentId, title: 'Greeting', instruction: INSTRUCTION[agentId] ?? '', ruleSetIds: [], start: true });
    if (!created.ok) throw new Error(JSON.stringify(created.error));
    const id = created.value;
    // The decision shows on the task; answer it there, as the inline card does.
    expect(await waitFor(() => (a.taskView.get(id)?.decisions.length ?? 0) > 0, 240_000)).toBe(true);
    const d = a.taskView.get(id)!.decisions[0]!;
    expect(d.origin.kind).toBe('labeo-mcp');
    const hello = d.prompt.kind === 'choice' ? d.prompt.options.find((o) => o.label === 'hello')?.id ?? d.prompt.options[0].id : null;
    expect(await a.taskView.answer(d.id, hello ? { kind: 'choice', optionId: hello } : { kind: 'question', text: 'hello' })).toBe(true);
    await a.scheduler.idle();
    const after = a.taskView.get(id)!;
    expect(after.task.state.status).toBe('review');
    // Live view: the agent's progress claim and the start / end lines, persisted for a reopened window.
    const lines = a.taskView.activity(id);
    expect(lines.some((l) => l.kind === 'progress' && l.source === 'labeo-mcp' && l.text === 'starting')).toBe(true);
    expect(lines.map((l) => l.text)).toEqual(expect.arrayContaining(['Started.', 'Finished.']));
    expect(await a.taskView.fileDiff(id, 'greeting.txt')).toMatch(/\+hello/i);
    expect(await a.taskView.snapshotCommit(id)).toBeNull(); // checkpoints, not commits
    expect(after.changeSet?.files.map((f) => (f.kind === 'renamed' ? f.to : f.path))).toEqual(['greeting.txt']);
    expect(fs.readFileSync(path.join(r, 'greeting.txt'), 'utf8').trim().toLowerCase()).toBe('hello');
  } finally {
    a.close();
  }
}

describe.runIf(CLAUDE)('M6 task view with the real Claude Code CLI', () => {
  it('create → progress → answer from the task → review → diff', async () => { await taskViewRun(CLAUDE_AGENT_ID); }, 300_000);
});

describe.runIf(CURSOR)('M6 task view with the real Cursor SDK', () => {
  it('create → progress → answer from the task → review → diff', async () => { await taskViewRun(CURSOR_AGENT_ID); }, 300_000);
});
