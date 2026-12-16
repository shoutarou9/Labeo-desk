// Multi-turn chats: a finished turn leaves the chat open, and each follow-up is a new turn in the SAME chat that
// resumes the SAME agent session (the session id stored on the run when the agent started).
import { describe, expect, it } from 'vitest';
import { ReviewService, sessionToResume } from './review-service';
import { applyTask, followUpMode, type Tx, type Uow } from '../orchestrator/run-orchestrator';
import { controlsFor } from '../../core/lifecycle/task-controls';
import type { Run, Task, TaskState } from '../../core/types/task';
import type { AgentSessionRef, IsoTimestamp, RunId, TaskId, WorkspaceId } from '../../core/types/primitives';

const at = '2026-11-24T10:00:00.000Z' as IsoTimestamp;
const ws = 'w1' as WorkspaceId;
const taskId = 't1' as TaskId;

/** A tiny in-memory store with the repository shape the services use. */
function memoryUow() {
  const table = <T extends { id: string }>() => {
    const m = new Map<string, { v: T; rev: number }>();
    return {
      get: (id: string) => m.get(id)?.v ?? null,
      revisionOf: (id: string) => m.get(id)?.rev ?? null,
      put: (v: T, rev: number | null) => {
        const cur = m.get(v.id)?.rev ?? null;
        if (cur !== rev) return { ok: false as const, error: { kind: 'stale' as const } };
        m.set(v.id, { v, rev: (rev ?? 0) + 1 });
        return { ok: true as const, value: undefined };
      },
    };
  };
  const tx = { tasks: table<Task>(), runs: table<Run>(), projects: { get: () => ({ id: 'p1' }) }, appendEvent: () => {} } as unknown as Tx;
  const uow: Uow = { transaction: (fn) => fn(tx), write: (fn) => Promise.resolve(fn(tx)) };
  return { tx, uow };
}

function run(id: string, sequence: number, session: string | null, status: 'succeeded' | 'failed' = 'succeeded'): Run {
  const state = status === 'succeeded'
    ? { status, since: at, result: { kind: 'no-changes' }, sessionRef: session as AgentSessionRef | null, usage: null }
    : { status, since: at, failure: { kind: 'agent-crashed', exitCode: 1 }, sessionRef: session as AgentSessionRef | null, usage: null };
  return { id: id as RunId, taskId, sequence, workspaceId: ws, purpose: sequence === 1 ? 'first' : 'follow-up', startedWith: { capabilities: { resumeSession: 'yes' } }, state } as unknown as Run;
}

/** Plays one agent turn: queued → running → finished (or failed), with the run stored like the orchestrator does. */
function playTurn(tx: Tx, r: Run, outcome: 'ok' | 'fail' = 'ok') {
  tx.runs.put(r, null);
  const t = tx.tasks.get(taskId)!;
  tx.tasks.put({ ...t, runIds: [...t.runIds, r.id] }, tx.tasks.revisionOf(taskId));
  applyTask(tx, taskId, { type: 'run-started', runId: r.id, workspaceId: ws } as never, at);
  if (outcome === 'ok') applyTask(tx, taskId, { type: 'run-finished', runId: r.id, result: { kind: 'no-changes' } }, at);
  else applyTask(tx, taskId, { type: 'run-failed', runId: r.id, attempt: 1, failure: { kind: 'agent-crashed', exitCode: 1 }, retryAt: null }, at);
}

const state = (tx: Tx): TaskState => tx.tasks.get(taskId)!.state;
const controls = (tx: Tx) => controlsFor(state(tx), { liveRunId: null, hasWorkspace: true });

function newChat() {
  const { tx, uow } = memoryUow();
  tx.tasks.put({ id: taskId, projectId: 'p1', instruction: 'Add a flag.', runIds: [], state: { status: 'queued', since: at, next: { kind: 'first' }, notBefore: null } } as unknown as Task, null);
  return { tx, review: new ReviewService({ uow, clock: { now: () => at }, ids: { next: () => 'x' } as never }) };
}

describe('multi-turn chat', () => {
  it('send → finishes → send again in the same chat: the second turn resumes the stored session, turns stay in order', async () => {
    const { tx, review } = newChat();

    // Turn 1: the agent reports session "sess-1" (Claude: SDK session_id; Cursor: agent id) and finishes.
    playTurn(tx, run('r1', 1, 'sess-1'));
    expect(state(tx).status).toBe('review'); // idle, not "done"
    expect(controls(tx).followUp).toBe(true); // composer stays enabled

    // Turn 2: follow-up in the same chat.
    expect((await review.requestChanges(taskId, 'Make it blue')).ok).toBe(true);
    const q = state(tx);
    expect(q.status).toBe('queued');
    if (q.status !== 'queued' || q.next.kind !== 'follow-up') throw new Error('expected a queued follow-up');
    expect(q.next).toEqual({ kind: 'follow-up', workspaceId: ws, message: 'Make it blue', resumeSession: 'sess-1' });
    expect(followUpMode(q.next, { instruction: 'Add a flag.' })).toEqual({ kind: 'resume', sessionRef: 'sess-1', message: 'Make it blue' });
    expect(controls(tx).followUp).toBe(false); // send is off while the turn is queued/running

    playTurn(tx, run('r2', 2, 'sess-1'));
    expect(state(tx).status).toBe('review');

    // Turn 3 still resumes the same session; all turns belong to the same chat, in order.
    expect((await review.requestChanges(taskId, 'And green')).ok).toBe(true);
    const q3 = state(tx);
    expect(q3.status === 'queued' && q3.next.kind === 'follow-up' && q3.next.resumeSession).toBe('sess-1');
    expect(tx.tasks.get(taskId)!.runIds).toEqual(['r1', 'r2']);
  });

  it('a failed turn keeps the composer enabled and the follow-up still resumes the session', async () => {
    const { tx, review } = newChat();
    playTurn(tx, run('r1', 1, 'sess-1'));
    await review.requestChanges(taskId, 'next');
    playTurn(tx, run('r2', 2, 'sess-1', 'failed'), 'fail');
    expect(state(tx).status).toBe('failed');
    expect(controls(tx).followUp).toBe(true);
    expect((await review.requestChanges(taskId, 'try again')).ok).toBe(true);
    const q = state(tx);
    expect(q.status === 'queued' && q.next.kind === 'follow-up' && q.next.resumeSession).toBe('sess-1');
  });

  it('a chat stored as "done" by an older build is not locked: a follow-up continues it in the same session', async () => {
    const { tx, review } = newChat();
    playTurn(tx, run('r1', 1, 'sess-old'));
    const t = tx.tasks.get(taskId)!;
    tx.tasks.put({ ...t, state: { status: 'done', since: at, outcome: { kind: 'no-changes', runId: 'r1' as RunId } } }, tx.tasks.revisionOf(taskId));
    expect(controls(tx).followUp).toBe(true);
    expect((await review.requestChanges(taskId, 'more')).ok).toBe(true);
    const q = state(tx);
    expect(q.status === 'queued' && q.next.kind === 'follow-up' && q.next).toEqual({ kind: 'follow-up', workspaceId: ws, message: 'more', resumeSession: 'sess-old' });
  });

  it('without a stored session the follow-up starts fresh with the chat as context', () => {
    expect(sessionToResume([run('r1', 1, null)])).toBeNull();
    expect(followUpMode({ kind: 'follow-up', workspaceId: ws, message: 'Make it blue', resumeSession: null }, { instruction: 'Add a flag.' }))
      .toEqual({ kind: 'fresh', instruction: 'Add a flag.\n\nMake it blue' });
  });

  it('uses the newest session a turn reported', () => {
    expect(sessionToResume([run('r1', 1, 'a'), run('r2', 2, 'b'), run('r3', 3, null, 'failed')])).toBe('b');
  });
});
