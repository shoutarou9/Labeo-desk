import type {
  AgentId,
  AgentSessionRef,
  BranchName,
  ChangeSetId,
  DecisionId,
  GitSha,
  IsoTimestamp,
  ProjectId,
  RuleSetId,
  RunId,
  TaskId,
  WorkspaceId,
} from './primitives';
import type { AgentCapabilities, AgentAvailability, AuthMode } from './agent';
import type { ApiKeySource, VendorSignInStatus } from './signin';
import type { ResolvedRuleBundle } from './rules';
import type { Usage } from './adapter';
import type { DecisionKind } from './decision';

/**
 * Task = what the user asked for ("add a dark mode toggle"). Lives until done or cancelled.
 * Run  = one attempt by one agent process to move the task forward. A task has 1..n runs
 *        (first run, retries, follow-ups, answers, crash resume).
 *
 * See docs/03-lifecycle.md for the statecharts. The transition maps at the bottom of this file are the
 * single source of truth for allowed transitions; the reducer must be typed against them.
 */

// =============================================================================
// Task
// =============================================================================

export interface Task {
  readonly id: TaskId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly instruction: string;
  readonly agentId: AgentId;
  /** The chat's model (null/absent = the agent's default). Changing it applies from the next turn. */
  readonly model?: string | null;
  /** The chat's reasoning effort for that model (null/absent = the model's default). Applies from the next turn. */
  readonly effort?: string | null;
  /**
   * Set when the user picked a model of another agent in the composer: the next follow-up starts a fresh session on
   * `agentId`, seeded with the failover handoff (task, summary, files changed, request). Cleared when that run starts.
   */
  readonly agentSwitch?: { readonly from: AgentId } | undefined;
  /** Set on a teammate's agent session: the role that goes into the system prompt of every run of this task. */
  readonly teammate?: { readonly name: string; readonly role: string } | undefined;
  /** Who created the task. Agent-created subtasks start in `proposed` and need the user's OK. */
  readonly origin: TaskOrigin;
  /** The branch the project was on when the task was created (info only). */
  readonly baseBranch: BranchName;
  /** Extra rule sets for this task only, on top of global and project rule sets. */
  readonly extraRuleSetIds: readonly RuleSetId[];
  readonly retryPolicy: RetryPolicy;
  readonly priority: 'normal' | 'high';
  readonly createdAt: IsoTimestamp;
  /** Ordered: first element is the first run. */
  readonly runIds: readonly RunId[];
  readonly state: TaskState;
  /** Optimistic concurrency: every persisted transition increments it. */
  readonly revision: number;
}

export type TaskOrigin =
  | { readonly kind: 'user' }
  | {
      /** Created through the Labeo MCP server (labeo_create_subtask / labeo_delegate_subtask). */
      readonly kind: 'agent-subtask';
      readonly parentTaskId: TaskId;
      readonly requestedByRunId: RunId;
      readonly relation: 'independent' | 'delegated';
      /** The agent's stated reason, shown labelled as the agent's. */
      readonly agentRationale: string;
      /** 1 for a subtask of a user task. Capped (default 1) so agents cannot build chains of subtasks. */
      readonly depth: number;
    };

export type TaskState =
  /** Saved from the task view without starting (M6). Start → queued; cancel → cancelled. */
  | { readonly status: 'draft'; readonly since: IsoTimestamp }
  /** Agent-proposed subtask waiting for the user: approve (to queued; the agent can be changed) or decline (to cancelled). */
  | { readonly status: 'proposed'; readonly since: IsoTimestamp }
  | { readonly status: 'queued'; readonly since: IsoTimestamp; readonly next: NextRun; readonly notBefore: IsoTimestamp | null }
  | { readonly status: 'running'; readonly since: IsoTimestamp; readonly runId: RunId; readonly workspaceId: WorkspaceId }
  | {
      readonly status: 'needs-decision';
      readonly since: IsoTimestamp;
      readonly decisionId: DecisionId;
      readonly decisionKind: DecisionKind;
      /** Present while an agent process is alive and waiting (live permission prompt). */
      readonly waitingRunId: RunId | null;
      readonly workspaceId: WorkspaceId | null;
    }
  /** The last run finished: the agent's turn is over and the task waits for a follow-up or to be closed. */
  /** `changeSetId`: what the last turn changed, when it changed files (absent after a turn with no file changes). */
  | { readonly status: 'review'; readonly since: IsoTimestamp; readonly workspaceId: WorkspaceId; readonly changeSetId?: ChangeSetId }
  /** `runId` is null when no run was known to be active (a decision without a waiting process). */
  | { readonly status: 'interrupted'; readonly since: IsoTimestamp; readonly runId: RunId | null; readonly workspaceId: WorkspaceId | null }
  | { readonly status: 'done'; readonly since: IsoTimestamp; readonly outcome: DoneOutcome }
  | { readonly status: 'failed'; readonly since: IsoTimestamp; readonly failure: Failure; readonly attempts: number; readonly workspaceId: WorkspaceId | null }
  | { readonly status: 'cancelled'; readonly since: IsoTimestamp; readonly by: 'user' | 'system'; readonly reason: CancelReason };

export type TaskStatus = TaskState['status'];

/**
 * Why the task is in the queue and what the next run will be. Each variant carries exactly what that run needs:
 * a first run has no workspace yet; every later run reuses the task's workspace.
 */
export type NextRun =
  | { readonly kind: 'first' }
  | { readonly kind: 'retry'; readonly workspaceId: WorkspaceId; readonly attempt: number; readonly after: Failure }
  | { readonly kind: 'follow-up'; readonly workspaceId: WorkspaceId; readonly message: string; readonly resumeSession: AgentSessionRef | null }
  | { readonly kind: 'answer'; readonly workspaceId: WorkspaceId; readonly decisionId: DecisionId; readonly resumeSession: AgentSessionRef }
  | { readonly kind: 'recover'; readonly workspaceId: WorkspaceId; readonly interruptedRunId: RunId; readonly resumeSession: AgentSessionRef | null };

export type DoneOutcome = { readonly kind: 'no-changes'; readonly runId: RunId };

export type CancelReason = 'cancelled-by-user' | 'project-removed' | 'agent-uninstalled' | 'proposal-declined' | 'parent-ended' | 'workspace-gone';

export interface RetryPolicy {
  /** Total attempts including the first. 1 = never retry automatically. */
  readonly maxAttempts: number;
  readonly backoff: { readonly kind: 'none' } | { readonly kind: 'exponential'; readonly initialMs: number; readonly maxMs: number };
  /** Only these failure kinds are retried automatically. Others go straight to `failed`. */
  readonly retryOn: readonly Failure['kind'][];
}

export type Failure =
  | { readonly kind: 'agent-error'; readonly message: string; readonly category: 'tool-failure' | 'context-overflow' | 'invalid-request' | 'unknown' }
  | { readonly kind: 'agent-crashed'; readonly exitCode: number | null }
  | { readonly kind: 'agent-unavailable'; readonly availability: Exclude<AgentAvailability, { status: 'ready' }> }
  /** `detail`: the agent's own error text (or why Labeo blocked the start), scrubbed and capped, for the Runs list. */
  | { readonly kind: 'auth-required'; readonly loginHint: string; readonly detail?: string }
  | { readonly kind: 'rate-limited'; readonly retryAfter: IsoTimestamp | null }
  | { readonly kind: 'quota-exhausted' }
  | { readonly kind: 'timeout'; readonly limit: 'wall-clock' | 'idle'; readonly limitMs: number }
  | { readonly kind: 'workspace-error'; readonly stage: 'create' | 'setup' | 'snapshot'; readonly message: string }
  | { readonly kind: 'protocol-error'; readonly message: string }; // adapter could not understand the agent's output

// =============================================================================
// Run
// =============================================================================

export interface Run {
  readonly id: RunId;
  readonly taskId: TaskId;
  readonly agentId: AgentId;
  /** 1-based, counts every run of the task. */
  readonly sequence: number;
  readonly purpose: NextRun['kind'];
  readonly workspaceId: WorkspaceId;
  /** The workspace snapshot the run started from; its ChangeSet is computed from here. */
  readonly startSha: GitSha;
  /** Snapshot of everything the run was started with, so a run is fully reproducible and auditable. */
  readonly startedWith: {
    readonly agentVersion: string;
    readonly capabilities: AgentCapabilities;
    readonly rules: ResolvedRuleBundle;
    /** Auth mode the run used (never the credential itself). */
    readonly authMode: AuthMode;
    /** In `api-key` mode: whether the key was pasted or minted by a Labeo-run sign-in (Cursor). Null otherwise. */
    readonly apiKeySource: ApiKeySource | null;
    readonly model: string | null;
  };
  /** Transcript file (JSONL) under the user's data dir. */
  readonly transcriptFile: string;
  readonly state: RunState;
  /** Set when this run moved to another agent mid-turn (Auto failover): the agent it left and why. */
  readonly failedOverFrom?: { readonly agentId: AgentId; readonly reason: FailoverReason } | undefined;
}

/** Why a turn moved to the other agent. */
export type FailoverReason = 'usage-limit' | 'not-signed-in' | 'crashed';

export type RunState =
  | { readonly status: 'preparing'; readonly since: IsoTimestamp } // workspace, rules, Labeo MCP endpoint
  | { readonly status: 'running'; readonly since: IsoTimestamp; readonly pid: number; readonly sessionRef: AgentSessionRef | null; readonly lastEventAt: IsoTimestamp }
  | { readonly status: 'awaiting-input'; readonly since: IsoTimestamp; readonly pid: number; readonly sessionRef: AgentSessionRef | null; readonly decisionId: DecisionId }
  | { readonly status: 'collecting'; readonly since: IsoTimestamp; readonly sessionRef: AgentSessionRef | null } // the agent's process has ended; Labeo records the result
  | { readonly status: 'succeeded'; readonly since: IsoTimestamp; readonly result: RunResult; readonly sessionRef: AgentSessionRef | null; readonly usage: Usage | null }
  | { readonly status: 'failed'; readonly since: IsoTimestamp; readonly failure: Failure; readonly sessionRef: AgentSessionRef | null; readonly usage: Usage | null }
  | { readonly status: 'cancelled'; readonly since: IsoTimestamp; readonly sessionRef: AgentSessionRef | null }
  | {
      /** Terminal for the run. Set on startup for any run found in an active state (the process is gone). */
      readonly status: 'interrupted';
      readonly since: IsoTimestamp;
      readonly lastActiveStatus: 'preparing' | 'running' | 'awaiting-input' | 'collecting';
      readonly sessionRef: AgentSessionRef | null;
    };

export type RunStatus = RunState['status'];

export type RunResult =
  /** The run's checkpoint turn changed files; the ChangeSet records which. */
  | { readonly kind: 'changes'; readonly changeSetId: ChangeSetId }
  | { readonly kind: 'no-changes' }
  /** The agent ended its turn with a question; the task moves to needs-decision. */
  | { readonly kind: 'asked-user'; readonly decisionId: DecisionId };

// =============================================================================
// Allowed transitions (type-level). The reducer signature is
//   transition<S extends TaskStatus>(state: Extract<TaskState,{status:S}>, event: TaskEvent)
//     => Result<Extract<TaskState,{status: TaskTransitions[S]}>, IllegalTransition>
// =============================================================================

export interface TaskTransitions {
  draft: 'queued' | 'cancelled'; // M6: user starts the draft / deletes it
  proposed: 'queued' | 'cancelled'; // user approves / declines (or the parent task ends first)
  queued: 'running' | 'cancelled' | 'failed'; // failed: agent unavailable / not authenticated when picked
  running: 'needs-decision' | 'review' | 'queued' | 'failed' | 'cancelled' | 'interrupted';
  'needs-decision': 'running' | 'queued' | 'cancelled' | 'interrupted';
  review: 'queued' | 'cancelled'; // follow-up / close
  interrupted: 'queued' | 'needs-decision' | 'cancelled';
  done: 'queued' | 'cancelled'; // legacy finished chats stay open: a follow-up continues them
  failed: 'queued' | 'cancelled'; // manual retry or follow-up; cancel releases the workspace
  cancelled: never;
}

export interface RunTransitions {
  preparing: 'running' | 'failed' | 'cancelled' | 'interrupted';
  running: 'awaiting-input' | 'collecting' | 'failed' | 'cancelled' | 'interrupted';
  'awaiting-input': 'running' | 'failed' | 'cancelled' | 'interrupted';
  collecting: 'succeeded' | 'failed' | 'interrupted';
  succeeded: never;
  failed: never;
  cancelled: never;
  interrupted: never;
}

// Compile-time guards: every status has an entry in its transition map, and every target is a real status.
type Assert<T extends true> = T;
type SameKeys<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export type _TaskMapComplete = Assert<SameKeys<TaskStatus, keyof TaskTransitions>>;
export type _RunMapComplete = Assert<SameKeys<RunStatus, keyof RunTransitions>>;
export type _TaskTargetsValid = Assert<TaskTransitions[keyof TaskTransitions] extends TaskStatus ? true : false>;
export type _RunTargetsValid = Assert<RunTransitions[keyof RunTransitions] extends RunStatus ? true : false>;

/** Statuses with no outgoing transitions (derived, so it cannot drift from the map). */
export type TerminalTaskStatus = { [S in TaskStatus]: TaskTransitions[S] extends never ? S : never }[TaskStatus]; // 'cancelled'
export type TerminalRunStatus = { [S in RunStatus]: RunTransitions[S] extends never ? S : never }[RunStatus];

/** Typed reducer signature (implementation comes in phase 1). */
export type TaskReducer = <S extends TaskStatus>(
  state: Extract<TaskState, { status: S }>,
  event: TaskEvent,
  at: IsoTimestamp,
) => import('./primitives').Result<Extract<TaskState, { status: TaskTransitions[S] }>, IllegalTransition>;

/** Inputs to the task reducer. Commands come from the user; the rest from the orchestrator. */
export type TaskEvent =
  // user commands
  | { readonly type: 'cancel' }
  /** A follow-up turn in the same chat. `workspaceId`: the chat's folder (from its last run), used when the state has none. */
  | { readonly type: 'request-changes'; readonly message: string; readonly resumeSession: AgentSessionRef | null; readonly workspaceId: WorkspaceId }
  | { readonly type: 'retry-manually' }
  /** Start a draft (M6). */
  | { readonly type: 'start-draft' }
  /** What the answer leads to is decided by DecisionService (it knows the decision kind); the reducer only applies it. */
  | { readonly type: 'decision-answered'; readonly decisionId: DecisionId; readonly then: DecisionThen }
  | { readonly type: 'approve-proposal'; readonly agentId: AgentId }
  | { readonly type: 'decline-proposal' }
  // orchestrator / scheduler
  | { readonly type: 'run-started'; readonly runId: RunId; readonly workspaceId: WorkspaceId }
  | { readonly type: 'run-awaiting-input'; readonly runId: RunId; readonly decisionId: DecisionId; readonly decisionKind: DecisionKind }
  /** The waiting run stopped waiting (Labeo MCP `pending`); the decision stays open and is answered after the turn (M5). */
  | { readonly type: 'decision-deferred'; readonly decisionId: DecisionId }
  | { readonly type: 'run-finished'; readonly runId: RunId; readonly result: RunResult }
  /** `attempt`: 1-based attempt number of the run that failed. `retryAt` null = not retried automatically. */
  | { readonly type: 'run-failed'; readonly runId: RunId; readonly attempt: number; readonly failure: Failure; readonly retryAt: IsoTimestamp | null }
  | { readonly type: 'start-blocked'; readonly failure: Failure }
  /** `runId` null = no run was known to be active. */
  | { readonly type: 'crash-detected'; readonly runId: RunId | null }
  | { readonly type: 'recovery-decided'; readonly outcome: RecoveryOutcome };

/** Where an answered decision takes the task (docs/03 needs-decision transitions). */
export type DecisionThen =
  /** Live permission answered: the waiting process continues. Needs `waitingRunId`. */
  | { readonly kind: 'continue-live' }
  /** Question or recovery answered: a new run. */
  | { readonly kind: 'queue'; readonly next: Exclude<NextRun, { kind: 'first' }> };

/** RecoveryService's verdict for an interrupted task (docs/03 crash recovery). */
export type RecoveryOutcome =
  | { readonly kind: 'auto-resume'; readonly next: Extract<NextRun, { kind: 'recover' }> }
  | { readonly kind: 'ask-user'; readonly decisionId: DecisionId }
  | { readonly kind: 'workspace-gone' };

/** Inputs to the run reducer (docs/03 run statechart). */
export type RunEvent =
  | { readonly type: 'spawned'; readonly pid: number; readonly sessionRef: AgentSessionRef | null }
  | { readonly type: 'prepare-failed'; readonly failure: Failure }
  | { readonly type: 'decision-needed'; readonly decisionId: DecisionId }
  | { readonly type: 'answer-delivered' }
  /**
   * A Labeo MCP decision (`labeo_request_decision`) outlived the agent's tool timeout: the call returned `pending`, the
   * decision stays open (origin rerouted to `agent-turn-ended`), and the agent goes on to end its turn (M5).
   */
  | { readonly type: 'decision-deferred' }
  | { readonly type: 'finished'; readonly report: import('./adapter').AgentRunReport }
  | { readonly type: 'timed-out'; readonly limit: 'wall-clock' | 'idle'; readonly limitMs: number }
  | { readonly type: 'protocol-error'; readonly message: string }
  | { readonly type: 'collected'; readonly result: RunResult; readonly usage: Usage | null }
  | { readonly type: 'collect-failed'; readonly failure: Failure }
  | { readonly type: 'cancelled' }
  | { readonly type: 'crash-detected' };

export interface IllegalTransition {
  readonly from: TaskStatus | RunStatus | VendorSignInStatus;
  readonly event: string;
  readonly message: string;
}
