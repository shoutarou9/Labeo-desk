import type { IsoTimestamp, Result } from '../types/primitives';
import type { IllegalTransition, TaskEvent, TaskState, TaskStatus, TaskTransitions } from '../types/task';
import { err, ok, type Assert, type Equals } from './result';

type StateOf<S extends TaskStatus> = Extract<TaskState, { status: S }>;
type Next<S extends TaskStatus> = Result<Extract<TaskState, { status: TaskTransitions[S] }>, IllegalTransition>;
type Handler<S extends TaskStatus> = (state: StateOf<S>, event: TaskEvent, at: IsoTimestamp) => Next<S>;

const illegal = (from: TaskStatus, event: TaskEvent, why = 'not allowed in this state'): Result<never, IllegalTransition> =>
  err({ from, event: event.type, message: `${event.type} ${why} (task ${from})` });

const cancelledByUser = (at: IsoTimestamp) => ({ status: 'cancelled', since: at, by: 'user', reason: 'cancelled-by-user' }) as const;

/**
 * One handler per status. The return type of each handler is limited to the statuses its entry in
 * `TaskTransitions` allows, so an illegal transition does not compile.
 */
const handlers: { [S in TaskStatus]: Handler<S> } = {
  draft: (s, e, at) => {
    switch (e.type) {
      case 'start-draft': return ok({ status: 'queued', since: at, next: { kind: 'first' }, notBefore: null });
      case 'cancel': return ok(cancelledByUser(at));
      default: return illegal(s.status, e);
    }
  },
  proposed: (s, e, at) => {
    switch (e.type) {
      case 'approve-proposal': return ok({ status: 'queued', since: at, next: { kind: 'first' }, notBefore: null });
      case 'decline-proposal': return ok({ status: 'cancelled', since: at, by: 'user', reason: 'proposal-declined' });
      case 'cancel': return ok(cancelledByUser(at));
      default: return illegal(s.status, e);
    }
  },
  queued: (s, e, at) => {
    switch (e.type) {
      case 'run-started': return ok({ status: 'running', since: at, runId: e.runId, workspaceId: e.workspaceId });
      case 'cancel': return ok(cancelledByUser(at));
      case 'start-blocked': {
        const attempts = s.next.kind === 'retry' ? s.next.attempt - 1 : 0;
        const workspaceId = s.next.kind === 'first' ? null : s.next.workspaceId;
        return ok({ status: 'failed', since: at, failure: e.failure, attempts, workspaceId });
      }
      default: return illegal(s.status, e);
    }
  },
  running: (s, e, at) => {
    switch (e.type) {
      case 'run-awaiting-input':
        if (e.runId !== s.runId) return illegal(s.status, e, 'for another run');
        return ok({ status: 'needs-decision', since: at, decisionId: e.decisionId, decisionKind: e.decisionKind, waitingRunId: s.runId, workspaceId: s.workspaceId });
      case 'run-finished': {
        if (e.runId !== s.runId) return illegal(s.status, e, 'for another run');
        const r = e.result;
        // With or without file changes the agent's turn is over and the chat stays open for a follow-up.
        if (r.kind === 'changes') return ok({ status: 'review', since: at, workspaceId: s.workspaceId, changeSetId: r.changeSetId });
        if (r.kind === 'no-changes') return ok({ status: 'review', since: at, workspaceId: s.workspaceId });
        return ok({ status: 'needs-decision', since: at, decisionId: r.decisionId, decisionKind: 'question', waitingRunId: null, workspaceId: s.workspaceId });
      }
      case 'run-failed':
        if (e.runId !== s.runId) return illegal(s.status, e, 'for another run');
        if (e.retryAt !== null) {
          return ok({ status: 'queued', since: at, next: { kind: 'retry', workspaceId: s.workspaceId, attempt: e.attempt + 1, after: e.failure }, notBefore: e.retryAt });
        }
        return ok({ status: 'failed', since: at, failure: e.failure, attempts: e.attempt, workspaceId: s.workspaceId });
      case 'cancel': return ok(cancelledByUser(at));
      case 'crash-detected': return ok({ status: 'interrupted', since: at, runId: s.runId, workspaceId: s.workspaceId });
      default: return illegal(s.status, e);
    }
  },
  'needs-decision': (s, e, at) => {
    switch (e.type) {
      case 'decision-answered': {
        if (e.decisionId !== s.decisionId) return illegal(s.status, e, 'for another decision');
        const t = e.then;
        switch (t.kind) {
          case 'continue-live':
            if (s.waitingRunId === null || s.workspaceId === null) return illegal(s.status, e, 'with no waiting process');
            return ok({ status: 'running', since: at, runId: s.waitingRunId, workspaceId: s.workspaceId });
          case 'queue': return ok({ status: 'queued', since: at, next: t.next, notBefore: null });
        }
        return illegal(s.status, e);
      }
      case 'decision-deferred':
        if (e.decisionId !== s.decisionId) return illegal(s.status, e, 'for another decision');
        if (s.waitingRunId === null || s.workspaceId === null) return illegal(s.status, e, 'with no waiting process');
        return ok({ status: 'running', since: at, runId: s.waitingRunId, workspaceId: s.workspaceId });
      case 'cancel': return ok(cancelledByUser(at));
      case 'crash-detected': return ok({ status: 'interrupted', since: at, runId: e.runId ?? s.waitingRunId, workspaceId: s.workspaceId });
      default: return illegal(s.status, e);
    }
  },
  review: (s, e, at) => {
    switch (e.type) {
      case 'request-changes':
        return ok({ status: 'queued', since: at, next: { kind: 'follow-up', workspaceId: s.workspaceId, message: e.message, resumeSession: e.resumeSession }, notBefore: null });
      case 'cancel': return ok(cancelledByUser(at));
      default: return illegal(s.status, e);
    }
  },
  interrupted: (s, e, at) => {
    switch (e.type) {
      case 'recovery-decided': {
        const o = e.outcome;
        switch (o.kind) {
          case 'auto-resume': return ok({ status: 'queued', since: at, next: o.next, notBefore: null });
          case 'ask-user': return ok({ status: 'needs-decision', since: at, decisionId: o.decisionId, decisionKind: 'recovery', waitingRunId: null, workspaceId: s.workspaceId });
          case 'workspace-gone': return ok({ status: 'cancelled', since: at, by: 'system', reason: 'workspace-gone' });
        }
        return illegal(s.status, e);
      }
      case 'cancel': return ok(cancelledByUser(at));
      default: return illegal(s.status, e);
    }
  },
  // Legacy: older builds ended a chat in `done`. A chat never closes, so a follow-up continues it.
  done: (s, e, at) => {
    switch (e.type) {
      case 'request-changes':
        return ok({ status: 'queued', since: at, next: { kind: 'follow-up', workspaceId: e.workspaceId, message: e.message, resumeSession: e.resumeSession }, notBefore: null });
      case 'cancel': return ok(cancelledByUser(at));
      default: return illegal(s.status, e);
    }
  },
  failed: (s, e, at) => {
    switch (e.type) {
      case 'request-changes':
        // A follow-up after a failed turn: same chat, same folder, same agent session when there is one.
        return ok({ status: 'queued', since: at, next: { kind: 'follow-up', workspaceId: s.workspaceId ?? e.workspaceId, message: e.message, resumeSession: e.resumeSession }, notBefore: null });
      case 'retry-manually': {
        if (s.workspaceId === null) return ok({ status: 'queued', since: at, next: { kind: 'first' }, notBefore: null });
        return ok({ status: 'queued', since: at, next: { kind: 'retry', workspaceId: s.workspaceId, attempt: s.attempts + 1, after: s.failure }, notBefore: null });
      }
      case 'cancel': return ok(cancelledByUser(at));
      default: return illegal(s.status, e);
    }
  },
  cancelled: (s, e) => illegal(s.status, e, 'after the task is cancelled'),
};

/** Applies one event. Never throws; illegal events return `IllegalTransition`. */
export function reduceTask<S extends TaskStatus>(state: StateOf<S>, event: TaskEvent, at: IsoTimestamp): Next<S> {
  return (handlers[state.status] as Handler<S>)(state, event, at);
}

/** Runtime copy of `TaskTransitions` (for property tests and diagnostics), proven equal to the type at compile time. */
export const TASK_TRANSITIONS = {
  draft: ['queued', 'cancelled'],
  proposed: ['queued', 'cancelled'],
  queued: ['running', 'cancelled', 'failed'],
  running: ['needs-decision', 'review', 'queued', 'failed', 'cancelled', 'interrupted'],
  'needs-decision': ['running', 'queued', 'cancelled', 'interrupted'],
  review: ['queued', 'cancelled'],
  interrupted: ['queued', 'needs-decision', 'cancelled'],
  done: ['queued', 'cancelled'],
  failed: ['queued', 'cancelled'],
  cancelled: [],
} as const satisfies { readonly [S in TaskStatus]: readonly TaskTransitions[S][] };

export type _TaskTableMatchesType = Assert<Equals<{ [S in TaskStatus]: (typeof TASK_TRANSITIONS)[S][number] }, { [S in TaskStatus]: TaskTransitions[S] }>>;
