import type { IsoTimestamp, Result } from '../types/primitives';
import type { AgentRunReport } from '../types/adapter';
import type { Failure, IllegalTransition, RunEvent, RunState, RunStatus, RunTransitions } from '../types/task';
import { err, ok, type Assert, type Equals } from './result';

type StateOf<S extends RunStatus> = Extract<RunState, { status: S }>;
type Next<S extends RunStatus> = Result<Extract<RunState, { status: RunTransitions[S] }>, IllegalTransition>;
type Handler<S extends RunStatus> = (state: StateOf<S>, event: RunEvent, at: IsoTimestamp) => Next<S>;

const illegal = (from: RunStatus, event: RunEvent, why = 'not allowed in this state'): Result<never, IllegalTransition> =>
  err({ from, event: event.type, message: `${event.type} ${why} (run ${from})` });

/**
 * An error text safe to keep and show: no account emails, no key/token-like strings, one line, capped. The CLI's auth
 * messages are short ("Invalid API key · Please run /login"); this keeps them diagnosable without holding secrets.
 */
export function scrubFailureDetail(text: string, max = 300): string {
  const t = text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
    .replace(/\b(sk-[\w-]{8,}|eyJ[\w-]{10,}\.[\w.-]+|[A-Za-z0-9_-]{40,})/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** Maps an agent's error report to the domain failure the retry policy understands. */
export function failureFromReport(outcome: Extract<AgentRunReport['outcome'], { kind: 'agent-error' | 'crashed' }>): Failure {
  if (outcome.kind === 'crashed') return { kind: 'agent-crashed', exitCode: outcome.exitCode };
  switch (outcome.category) {
    case 'auth': {
      const detail = scrubFailureDetail(outcome.message);
      return { kind: 'auth-required', loginHint: 'agent.auth.signInAgain', ...(detail ? { detail } : {}) };
    }
    case 'rate-limit': return { kind: 'rate-limited', retryAfter: null };
    case 'quota': return { kind: 'quota-exhausted' };
    case 'context-overflow':
    case 'invalid-request':
    case 'tool-failure':
    case 'unknown': return { kind: 'agent-error', message: outcome.message, category: outcome.category };
  }
}

const handlers: { [S in RunStatus]: Handler<S> } = {
  preparing: (s, e, at) => {
    switch (e.type) {
      case 'spawned': return ok({ status: 'running', since: at, pid: e.pid, sessionRef: e.sessionRef, lastEventAt: at });
      case 'prepare-failed': return ok({ status: 'failed', since: at, failure: e.failure, sessionRef: null, usage: null });
      case 'cancelled': return ok({ status: 'cancelled', since: at, sessionRef: null });
      case 'crash-detected': return ok({ status: 'interrupted', since: at, lastActiveStatus: 'preparing', sessionRef: null });
      default: return illegal(s.status, e);
    }
  },
  running: (s, e, at) => {
    switch (e.type) {
      case 'decision-needed': return ok({ status: 'awaiting-input', since: at, pid: s.pid, sessionRef: s.sessionRef, decisionId: e.decisionId });
      case 'finished': {
        const o = e.report.outcome;
        const sessionRef = e.report.sessionRef ?? s.sessionRef;
        switch (o.kind) {
          case 'completed':
          case 'asked-user': return ok({ status: 'collecting', since: at, sessionRef });
          case 'cancelled': return ok({ status: 'cancelled', since: at, sessionRef });
          case 'agent-error':
          case 'crashed': return ok({ status: 'failed', since: at, failure: failureFromReport(o), sessionRef, usage: e.report.usage });
        }
        return illegal(s.status, e);
      }
      case 'timed-out': return ok({ status: 'failed', since: at, failure: { kind: 'timeout', limit: e.limit, limitMs: e.limitMs }, sessionRef: s.sessionRef, usage: null });
      case 'protocol-error': return ok({ status: 'failed', since: at, failure: { kind: 'protocol-error', message: e.message }, sessionRef: s.sessionRef, usage: null });
      case 'cancelled': return ok({ status: 'cancelled', since: at, sessionRef: s.sessionRef });
      case 'crash-detected': return ok({ status: 'interrupted', since: at, lastActiveStatus: 'running', sessionRef: s.sessionRef });
      default: return illegal(s.status, e);
    }
  },
  'awaiting-input': (s, e, at) => {
    switch (e.type) {
      case 'answer-delivered':
      case 'decision-deferred': return ok({ status: 'running', since: at, pid: s.pid, sessionRef: s.sessionRef, lastEventAt: at });
      case 'timed-out': return ok({ status: 'failed', since: at, failure: { kind: 'timeout', limit: e.limit, limitMs: e.limitMs }, sessionRef: s.sessionRef, usage: null });
      case 'protocol-error': return ok({ status: 'failed', since: at, failure: { kind: 'protocol-error', message: e.message }, sessionRef: s.sessionRef, usage: null });
      case 'cancelled': return ok({ status: 'cancelled', since: at, sessionRef: s.sessionRef });
      case 'crash-detected': return ok({ status: 'interrupted', since: at, lastActiveStatus: 'awaiting-input', sessionRef: s.sessionRef });
      default: return illegal(s.status, e);
    }
  },
  collecting: (s, e, at) => {
    switch (e.type) {
      case 'collected': return ok({ status: 'succeeded', since: at, result: e.result, sessionRef: s.sessionRef, usage: e.usage });
      case 'collect-failed': return ok({ status: 'failed', since: at, failure: e.failure, sessionRef: s.sessionRef, usage: null });
      case 'crash-detected': return ok({ status: 'interrupted', since: at, lastActiveStatus: 'collecting', sessionRef: s.sessionRef });
      default: return illegal(s.status, e);
    }
  },
  succeeded: (s, e) => illegal(s.status, e, 'after the run ended'),
  failed: (s, e) => illegal(s.status, e, 'after the run ended'),
  cancelled: (s, e) => illegal(s.status, e, 'after the run ended'),
  interrupted: (s, e) => illegal(s.status, e, 'after the run ended'),
};

export function reduceRun<S extends RunStatus>(state: StateOf<S>, event: RunEvent, at: IsoTimestamp): Next<S> {
  return (handlers[state.status] as Handler<S>)(state, event, at);
}

export const RUN_TRANSITIONS = {
  preparing: ['running', 'failed', 'cancelled', 'interrupted'],
  running: ['awaiting-input', 'collecting', 'failed', 'cancelled', 'interrupted'],
  'awaiting-input': ['running', 'failed', 'cancelled', 'interrupted'],
  collecting: ['succeeded', 'failed', 'interrupted'],
  succeeded: [],
  failed: [],
  cancelled: [],
  interrupted: [],
} as const satisfies { readonly [S in RunStatus]: readonly RunTransitions[S][] };

export type _RunTableMatchesType = Assert<Equals<{ [S in RunStatus]: (typeof RUN_TRANSITIONS)[S][number] }, { [S in RunStatus]: RunTransitions[S] }>>;
