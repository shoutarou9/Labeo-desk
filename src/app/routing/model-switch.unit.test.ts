// Picking any agent's model per message in the same chat: the same agent continues its session; another agent starts a
// fresh session seeded with the failover handoff (task, summary, files changed, request); no change while a turn runs.
import { describe, expect, it } from 'vitest';
import type { AgentId, IsoTimestamp, RunId, TaskId } from '../../core/types/primitives';
import type { NextRun, Run, Task } from '../../core/types/task';
import { followUpMode, switchMode, turnStart } from '../orchestrator/run-orchestrator';
import { canSwitchModel, TaskViewService } from '../task-view/task-view-service';
const CLAUDE_ID = 'claude-code' as AgentId;
const CURSOR_ID = 'cursor-cli' as AgentId;

const at = '2026-11-26T10:00:00.000Z' as IsoTimestamp;
const followUp = (message: string, resumeSession: string | null = 'sess-1'): Extract<NextRun, { kind: 'follow-up' }> =>
  ({ kind: 'follow-up', workspaceId: 'w1', message, resumeSession } as never);

/** A TaskViewService over an in-memory store: one chat whose last run ran on `lastAgent`. */
function setup(status: Task['state']['status'], lastAgent: AgentId = CLAUDE_ID) {
  const run = { id: 'r1' as RunId, agentId: lastAgent } as unknown as Run;
  let task = {
    id: 't1', agentId: CLAUDE_ID, model: 'claude-sonnet-5-5', effort: 'high', instruction: 'Add a login page', runIds: ['r1'], revision: 1,
    state: { status, since: at },
  } as unknown as Task;
  const tx = {
    tasks: { get: () => task, revisionOf: () => task.revision, put: (t: Task) => { task = t; return { ok: true }; } },
    runs: { get: () => run },
    appendEvent: () => {},
  };
  const adapters = new Map([[CLAUDE_ID, { id: CLAUDE_ID }], [CURSOR_ID, { id: CURSOR_ID }]]);
  const svc = new TaskViewService({ uow: { transaction: (f: (x: typeof tx) => unknown) => f(tx), write: (f: (x: typeof tx) => unknown) => Promise.resolve(f(tx)) }, adapters: { get: (id: AgentId) => adapters.get(id) ?? null } } as never);
  return { svc, task: () => task };
}

describe('model pick per message', () => {
  it('same-agent model change keeps the session', async () => {
    const { svc, task } = setup('review');
    expect(await svc.setAgentModel('t1' as TaskId, CLAUDE_ID, 'claude-opus-5-5')).toBe(true);
    expect(task().agentId).toBe(CLAUDE_ID);
    expect(task().model).toBe('claude-opus-5-5');
    expect(task().agentSwitch).toBeUndefined();

    const next = followUp('Now add tests');
    const start = turnStart(next, task(), { agentId: CLAUDE_ID });
    expect(start).toEqual({ agentId: CLAUDE_ID, switched: false });
    expect(followUpMode(next, task())).toEqual({ kind: 'resume', sessionRef: 'sess-1', message: 'Now add tests' });
  });

  it('cross-agent model change starts a new session with the handoff', async () => {
    const { svc, task } = setup('review');
    expect(await svc.setAgentModel('t1' as TaskId, CURSOR_ID, 'gpt-5')).toBe(true);
    expect(task().agentId).toBe(CURSOR_ID);
    expect(task().model).toBe('gpt-5');
    expect(task().effort).toBeNull(); // efforts belong to the other agent's model
    expect(task().agentSwitch).toEqual({ from: CLAUDE_ID });

    const next = followUp('Now add tests');
    const start = turnStart(next, task(), { agentId: CLAUDE_ID });
    expect(start).toEqual({ agentId: CURSOR_ID, switched: true });
    const mode = switchMode(task(), next.message, 'User: Add a login page\nAgent: Done, added login.tsx', ['src/login.tsx', 'src/login.tsx', 'src/app.tsx']);
    expect(mode.kind).toBe('fresh'); // never resumes the other agent's session
    const seed = (mode as { instruction: string }).instruction;
    expect(seed).toContain('the user chose you for the next message');
    expect(seed).toContain('Task: Add a login page');
    expect(seed).toContain('Conversation so far (summary): User: Add a login page');
    expect(seed).toContain('Files changed so far: src/login.tsx, src/app.tsx');
    expect(seed).toContain('Current request: Now add tests');
  });

  it('switching back to the session agent before sending cancels the pending handoff', async () => {
    const { svc, task } = setup('review');
    await svc.setAgentModel('t1' as TaskId, CURSOR_ID, null);
    await svc.setAgentModel('t1' as TaskId, CLAUDE_ID, null);
    expect(task().agentSwitch).toBeUndefined();
    expect(turnStart(followUp('x'), task(), { agentId: CLAUDE_ID })).toEqual({ agentId: CLAUDE_ID, switched: false });
  });

  it('after a failover the session agent is the last run\'s: no switch is invented', () => {
    // The chat says Claude, but the last run failed over to Cursor; nothing was picked.
    const t = { agentId: CLAUDE_ID, agentSwitch: undefined } as Pick<Task, 'agentId' | 'agentSwitch'>;
    expect(turnStart(followUp('x'), t, { agentId: CURSOR_ID })).toEqual({ agentId: CURSOR_ID, switched: false });
  });

  it('no change allowed while a run is in progress', async () => {
    for (const status of ['queued', 'running', 'needs-decision'] as const) {
      expect(canSwitchModel(status)).toBe(false);
      const { svc, task } = setup(status);
      expect(await svc.setAgentModel('t1' as TaskId, CURSOR_ID, 'gpt-5')).toBe(false);
      expect(await svc.setAgentModel('t1' as TaskId, CLAUDE_ID, 'claude-opus-5-5')).toBe(false);
      expect(task().agentId).toBe(CLAUDE_ID);
      expect(task().model).toBe('claude-sonnet-5-5');
    }
    expect(canSwitchModel('review')).toBe(true);
  });

  it('rejects an unknown agent', async () => {
    const { svc } = setup('review');
    expect(await svc.setAgentModel('t1' as TaskId, 'nope' as AgentId, null)).toBe(false);
  });
});
