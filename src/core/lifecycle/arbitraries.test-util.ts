// fast-check arbitraries for lifecycle property tests. Ids come from tiny pools so that "same run" / "same decision"
// checks in the reducers are hit often, which is what lets random walks reach every transition.
import fc from 'fast-check';
import type { AgentSessionRef, ChangeSetId, DecisionId, IsoTimestamp, RunId, WorkspaceId, AgentId } from '../types/primitives';
import type { DecisionThen, Failure, NextRun, RecoveryOutcome, RunEvent, RunResult, RunState, TaskEvent, TaskState } from '../types/task';
import type { AgentRunReport } from '../types/adapter';
import type { SignInEvent, SignInCredentialInfo, VendorSignInState } from '../types/signin';
import type { SecretRef } from '../types/primitives';

const brand = <T>(xs: readonly string[]) => fc.constantFrom(...(xs as unknown as T[]));
export const at = '2026-11-17T00:00:00.000Z' as IsoTimestamp;
export const runId = brand<RunId>(['r1', 'r2']);
export const ws = brand<WorkspaceId>(['w1']);
export const decisionId = brand<DecisionId>(['d1', 'd2']);
const session = fc.option(brand<AgentSessionRef>(['s1']), { nil: null });
const sessionNonNull = brand<AgentSessionRef>(['s1']);
const failure: fc.Arbitrary<Failure> = fc.oneof(
  fc.constant({ kind: 'agent-crashed', exitCode: 1 } as const),
  fc.constant({ kind: 'quota-exhausted' } as const),
  fc.constant({ kind: 'protocol-error', message: 'x' } as const),
);
const nextNonFirst: fc.Arbitrary<Exclude<NextRun, { kind: 'first' }>> = fc.oneof(
  fc.record({ kind: fc.constant('retry' as const), workspaceId: ws, attempt: fc.integer({ min: 2, max: 4 }), after: failure }),
  fc.record({ kind: fc.constant('follow-up' as const), workspaceId: ws, message: fc.constant('m'), resumeSession: session }),
  fc.record({ kind: fc.constant('answer' as const), workspaceId: ws, decisionId, resumeSession: sessionNonNull }),
  fc.record({ kind: fc.constant('recover' as const), workspaceId: ws, interruptedRunId: runId, resumeSession: session }),
);
const nextRun: fc.Arbitrary<NextRun> = fc.oneof(fc.constant({ kind: 'first' } as const), nextNonFirst);
const runResult: fc.Arbitrary<RunResult> = fc.oneof(
  fc.record({ kind: fc.constant('changes' as const), changeSetId: fc.constantFrom('cs1', 'cs2').map((s) => s as ChangeSetId) }),
  fc.constant({ kind: 'no-changes' } as const),
  fc.record({ kind: fc.constant('asked-user' as const), decisionId }),
);
const then: fc.Arbitrary<DecisionThen> = fc.oneof(
  fc.constant({ kind: 'continue-live' } as const),
  fc.record({ kind: fc.constant('queue' as const), next: nextNonFirst }),
);
const recovery: fc.Arbitrary<RecoveryOutcome> = fc.oneof(
  fc.record({ kind: fc.constant('auto-resume' as const), next: fc.record({ kind: fc.constant('recover' as const), workspaceId: ws, interruptedRunId: runId, resumeSession: session }) }),
  fc.record({ kind: fc.constant('ask-user' as const), decisionId }),
  fc.constant({ kind: 'workspace-gone' } as const),
);

export const taskEvent: fc.Arbitrary<TaskEvent> = fc.oneof(
  fc.constant({ type: 'cancel' } as const),
  fc.record({ type: fc.constant('request-changes' as const), message: fc.constant('more'), resumeSession: session, workspaceId: ws }),
  fc.constant({ type: 'retry-manually' } as const),
  fc.constant({ type: 'start-draft' } as const),
  fc.record({ type: fc.constant('decision-answered' as const), decisionId, then }),
  fc.record({ type: fc.constant('decision-deferred' as const), decisionId }),
  fc.constant({ type: 'approve-proposal', agentId: 'fake' as AgentId } as const),
  fc.constant({ type: 'decline-proposal' } as const),
  fc.record({ type: fc.constant('run-started' as const), runId, workspaceId: ws }),
  fc.record({ type: fc.constant('run-awaiting-input' as const), runId, decisionId, decisionKind: fc.constantFrom('permission' as const, 'question' as const) }),
  fc.record({ type: fc.constant('run-finished' as const), runId, result: runResult }),
  fc.record({ type: fc.constant('run-failed' as const), runId, attempt: fc.integer({ min: 1, max: 3 }), failure, retryAt: fc.option(fc.constant(at), { nil: null }) }),
  fc.record({ type: fc.constant('start-blocked' as const), failure }),
  fc.record({ type: fc.constant('crash-detected' as const), runId: fc.option(runId, { nil: null }) }),
  fc.record({ type: fc.constant('recovery-decided' as const), outcome: recovery }),
);

export const initialTaskState: fc.Arbitrary<TaskState> = fc.oneof(
  fc.constant({ status: 'draft', since: at } as const),
  fc.constant({ status: 'proposed', since: at } as const),
  fc.record({ status: fc.constant('queued' as const), since: fc.constant(at), next: nextRun, notBefore: fc.constant(null) }),
  // Legacy: older builds stored finished chats as `done`; nothing reaches it now, but stored rows still load into it.
  fc.record({ status: fc.constant('done' as const), since: fc.constant(at), outcome: fc.record({ kind: fc.constant('no-changes' as const), runId }) }),
);

const report: fc.Arbitrary<AgentRunReport> = fc.record({
  outcome: fc.oneof(
    fc.constant({ kind: 'completed' } as const),
    fc.constant({ kind: 'asked-user', question: 'q' } as const),
    fc.constant({ kind: 'cancelled' } as const),
    fc.constant({ kind: 'agent-error', message: 'x', category: 'rate-limit' } as const),
    fc.constant({ kind: 'crashed', exitCode: null } as const),
  ),
  sessionRef: session, finalMessage: fc.constant(null), usage: fc.constant(null), claimedTouchedPaths: fc.constant([]),
});
export const runEvent: fc.Arbitrary<RunEvent> = fc.oneof(
  fc.record({ type: fc.constant('spawned' as const), pid: fc.constant(42), sessionRef: session }),
  fc.record({ type: fc.constant('prepare-failed' as const), failure }),
  fc.record({ type: fc.constant('decision-needed' as const), decisionId }),
  fc.constant({ type: 'answer-delivered' } as const),
  fc.constant({ type: 'decision-deferred' } as const),
  fc.record({ type: fc.constant('finished' as const), report }),
  fc.constant({ type: 'timed-out', limit: 'idle', limitMs: 1 } as const),
  fc.constant({ type: 'protocol-error', message: 'bad line' } as const),
  fc.record({ type: fc.constant('collected' as const), result: runResult, usage: fc.constant(null) }),
  fc.record({ type: fc.constant('collect-failed' as const), failure }),
  fc.constant({ type: 'cancelled' } as const),
  fc.constant({ type: 'crash-detected' } as const),
);
export const initialRunState: RunState = { status: 'preparing', since: at };

const credential: SignInCredentialInfo = { ref: 'cm:cursor' as SecretRef, keyName: 'Labeo - PC', backendUrl: 'https://api.cursor.example', createdAt: at, expiresAt: at };
export const signInEvent: fc.Arbitrary<SignInEvent> = fc.oneof(
  fc.constant({ type: 'login-url', loginUrl: 'https://cursor.example/login', giveUpAt: at } as const),
  fc.constant({ type: 'key-minted' } as const),
  fc.constant({ type: 'verified', credential } as const),
  fc.constantFrom(...(['timed-out', 'api-key-blocked', 'verification-failed', 'network', 'unknown'] as const)).map((reason) => ({ type: 'failed', reason }) as const),
  fc.constant({ type: 'cancel' } as const),
  fc.constant({ type: 'expired' } as const),
  fc.constant({ type: 'sign-out' } as const),
  fc.constant({ type: 'dismiss' } as const),
);
export const initialSignInStates: readonly VendorSignInState[] = [
  { status: 'idle' },
  { status: 'succeeded', since: at, credential },
  { status: 'expired', since: at, credential },
];

