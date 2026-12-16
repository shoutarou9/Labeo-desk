import type {
  AbsolutePath,
  AgentId,
  BranchName,
  ChangeSetId,
  DecisionId,
  GitSha,
  IsoTimestamp,
  McpCallId,
  NonEmptyArray,
  NotificationId,
  ProjectId,
  RelativePath,
  Result,
  RunId,
  SecretRef,
  TaskId,
  WorkspaceId,
} from './primitives';
import type { AgentAdapter } from './adapter';
import type { ChangeSet, FileChange } from './changeset';
import type { AnyDecisionRequest, DecisionAnswer, DecisionPrompt } from './decision';
import type { PlainExplanation, RunExplanation } from './explanation';
import type { DomainEvent, DomainEventEnvelope } from './events';
import type { NotificationCounts, NotificationRecord } from './notification';
import type { Project, WorkspaceSetup } from './project';
import type { ResolvedRuleBundle, RuleSet } from './rules';
import type { Run, Task } from './task';
import type { Workspace } from './workspace';
import type { LabeoMcpEndpoint, LabeoMcpToolName } from './mcp';

/**
 * Ports: interfaces the application layer depends on. Implementations live in src/infra (or src/adapters for agents)
 * and are wired in the composition root. Every port has an in-memory fake for tests.
 *
 * Extension points for the pillars are ports too, so phase-N features plug in without changing phase-1 modules:
 * RuleProvider (Design), NotificationStore (Time), DecisionExplainer (learning).
 */

// ---- Persistence -------------------------------------------------------------

/**
 * One recorded save, delete, or outbox append, in the order it happened inside `write`.
 * `tasks` / `runs` / `workspaces` / `change_sets` / `decisions` / `explanations` only.
 * Projects stay on the Rust commands `projects:add` and `projects:chats`.
 */
export type RecordedChange =
  | { readonly kind: 'put'; readonly table: 'tasks' | 'runs' | 'workspaces' | 'change_sets' | 'decisions' | 'explanations'; readonly id: string; readonly entity: unknown; readonly expectedRevision: number | null }
  | { readonly kind: 'remove'; readonly table: 'tasks' | 'runs' | 'workspaces' | 'change_sets' | 'decisions' | 'explanations'; readonly id: string }
  | { readonly kind: 'event'; readonly id: string; readonly at: IsoTimestamp; readonly event: DomainEvent };

/** Persists a `write` once Node has rolled its local transaction back. Rejects on failure; Node does not save instead. */
export interface SaveClerk {
  save(changes: readonly RecordedChange[]): Promise<void>;
}

/** Rust wrote a row after this change list was built. `write` reads again and tries the save once more. */
export class StaleSave extends Error {
  constructor() { super('failed to save'); this.name = 'StaleSave'; }
}

export interface UnitOfWork {
  /** Runs `fn` in one SQLite transaction. Events appended inside it are committed atomically with the state. */
  transaction<T>(fn: (tx: Repositories & { appendEvent(e: DomainEvent): void }) => T): T;
  /**
   * Same synchronous `fn` as `transaction`, returned as a Promise.
   * No save clerk: Node commits one transaction, then notifies outbox subscribers.
   * With a save clerk: runs are queued, the local transaction is always rolled back, and the clerk receives the recorded changes.
   */
  write<T>(fn: (tx: Repositories & { appendEvent(e: DomainEvent): void }) => T): Promise<T>;
}

export interface Repositories {
  readonly projects: Repository<ProjectId, Project> & { list(): readonly Project[] };
  readonly tasks: Repository<TaskId, Task> & { listActive(): readonly Task[]; listByProject(id: ProjectId): readonly Task[] };
  readonly runs: Repository<RunId, Run> & { listNonTerminal(): readonly Run[] };
  readonly workspaces: Repository<WorkspaceId, Workspace>;
  readonly changeSets: Repository<ChangeSetId, ChangeSet>;
  readonly decisions: Repository<DecisionId, AnyDecisionRequest> & { listOpen(): readonly AnyDecisionRequest[]; listByTask(id: TaskId): readonly AnyDecisionRequest[] };
  readonly ruleSets: Repository<RuleSet['id'], RuleSet>;
  readonly explanations: Repository<RunId, RunExplanation> & { listByTask(id: TaskId): readonly RunExplanation[] };
}

export interface Repository<Id, T> {
  get(id: Id): T | null;
  /** The stored revision, for the next `put`; null when the entity doesn't exist. */
  revisionOf(id: Id): number | null;
  /** Fails with `stale` if `expectedRevision` does not match (optimistic concurrency). */
  put(entity: T, expectedRevision: number | null): Result<void, { readonly kind: 'stale' }>;
  /** Deletes the row (no-op when absent). Used only when the user deletes a chat. */
  remove(id: Id): void;
}

export interface EventOutbox {
  readAfter(sequence: number, limit: number): readonly DomainEventEnvelope[];
  subscribe(consumerId: string, handler: (e: DomainEventEnvelope) => Promise<void>): () => void;
}

// ---- Git / isolation ---------------------------------------------------------

/** Detects whether a folder is inside a git repository (optional). Read-only; never changes the repo. */
export interface RepoInspector {
  inspect(path: string): Promise<
    | { readonly kind: 'repo'; readonly root: AbsolutePath; readonly headBranch: BranchName | null }
    | { readonly kind: 'not-a-repo' }
    | { readonly kind: 'not-found' }
    | { readonly kind: 'git-missing' }
  >;
}

/** Prepares the place an agent works: the window's folder itself (no worktrees, no git snapshot commits). */
export interface WorkspaceManager {
  create(req: { readonly project: Project; readonly taskId: TaskId; readonly baseBranch: BranchName; readonly setup: WorkspaceSetup }): Promise<Result<Workspace, WorkspaceError>>;
  /** Write injected rule files into the project folder. */
  writeUntracked(ws: Workspace, files: readonly { readonly path: RelativePath; readonly content: string }[]): Promise<Result<void, WorkspaceError>>;
  /**
   * Closes the task's current turn and reports whether it changed files. In the direct workspace the result is the
   * checkpoint turn (`ckpt:<turnId>`), not a commit; `changed` is false when the turn touched nothing. `runId`: the run
   * whose turn to close when it is no longer the live one (startup recovery after a crash).
   */
  snapshot(ws: Workspace, message: string, runId?: RunId): Promise<Result<{ readonly sha: GitSha; readonly changed: boolean }, WorkspaceError>>;
  /** Files changed between two snapshots (from the checkpoint of `to` in the direct workspace). */
  diff(ws: Workspace, from: GitSha, to: GitSha): Promise<readonly FileChange[]>;
  release(ws: Workspace, opts: { readonly keepBranch: boolean }): Promise<Result<void, WorkspaceError>>;
  findOrphans(project: Project): Promise<readonly { readonly path: AbsolutePath; readonly branch: BranchName }[]>;
}

export type WorkspaceError =
  | { readonly kind: 'git-missing' }
  | { readonly kind: 'not-a-repo' }
  | { readonly kind: 'path-too-long'; readonly path: string }
  | { readonly kind: 'tracked-path-collision'; readonly path: RelativePath }
  | { readonly kind: 'locked'; readonly detail: string } // file held open on Windows (dev server, editor, antivirus)
  | { readonly kind: 'git-failed'; readonly args: readonly string[]; readonly stderr: string };

// ---- Agents ------------------------------------------------------------------

export interface AgentRegistry {
  register(adapter: AgentAdapter): Result<void, { readonly kind: 'duplicate-id' | 'contract-mismatch' }>;
  get(id: AgentId): AgentAdapter | null;
  list(): readonly AgentAdapter[];
}

/**
 * The Labeo MCP server (infra/mcp). Opens one endpoint per run; tool calls are dispatched to the `LabeoMcpHandler`
 * (app/labeo-mcp) given to it in the composition root.
 */
export interface LabeoMcpGateway {
  /** Called during the run's `preparing` step. The endpoint is revoked automatically when the run reaches a terminal state. */
  open(req: { readonly runId: RunId; readonly taskId: TaskId; readonly tools: NonEmptyArray<LabeoMcpToolName> }): Promise<Result<LabeoMcpEndpoint, string>>;
  close(runId: RunId): Promise<void>;
  /** Deliver the user's answer to a blocked `labeo_request_decision` call. `call-gone` = the call already timed out or the run ended. */
  resolveDecision(callId: McpCallId, answer: Extract<DecisionAnswer, { kind: 'question' | 'choice' }>): Result<void, { readonly kind: 'call-gone' }>;
}

// ---- Pillar extension points -------------------------------------------------

/** Design: resolves the rule bundle for a run. The app reads the user-wide skill vault; no skills is an empty bundle. */
export interface RuleProvider {
  resolve(req: { readonly projectId: ProjectId; readonly taskId: TaskId }): ResolvedRuleBundle;
}

/** Learning: plain-language explanation for a permission prompt. Local catalogue first; no model calls. */
export interface DecisionExplainer {
  explain(prompt: DecisionPrompt): PlainExplanation | null;
}

/** Time (M7): the stored notifications (inbox, unread counts). */
export interface NotificationStore {
  /** Inserts unless a notification with the same `sourceKey` exists. Returns the stored one, and whether it is new. */
  insert(n: NotificationRecord): { readonly record: NotificationRecord; readonly created: boolean };
  get(id: NotificationId): NotificationRecord | null;
  list(opts: { readonly limit: number; readonly unreadOnly?: boolean }): NotificationRecord[];
  markRead(ids: readonly NotificationId[] | 'all', at: IsoTimestamp): number;
  markTaskRead(taskId: TaskId, at: IsoTimestamp): number;
  counts(): Omit<NotificationCounts, 'tasksNeedingYou'>;
}

// ---- OS services -------------------------------------------------------------

/**
 * Encrypted at rest with Windows DPAPI, scoped to the Windows user. Two backings, encoded in the returned ref:
 * `safe-storage` (Electron safeStorage blob in SQLite) for pasted API keys, and `credential-manager` (a Windows
 * Credential Manager generic credential) for keys minted by a Labeo-run vendor sign-in (Cursor, signin.ts).
 * Values never reach plain files, logs or the renderer.
 */
export interface SecretStore {
  put(label: string, value: string, backing: 'safe-storage' | 'credential-manager'): Promise<SecretRef>;
  /** Only the process supervisor calls this, right before spawning a child. Never exposed over IPC. */
  reveal(ref: SecretRef): Promise<string | null>;
  remove(ref: SecretRef): Promise<void>;
}

export interface Clock {
  now(): IsoTimestamp;
}

export interface IdFactory {
  next<T extends string>(): T;
}

// ---- Application services (what IPC handlers call) ----------------------------

export interface TaskCommands {
  create(req: { readonly projectId: ProjectId; readonly instruction: string; readonly agentId: AgentId; readonly title?: string }): Promise<Result<TaskId, string>>;
  cancel(taskId: TaskId): Promise<Result<void, string>>;
  requestChanges(taskId: TaskId, message: string): Promise<Result<void, string>>;
  retry(taskId: TaskId): Promise<Result<void, string>>;
  answer(decisionId: DecisionId, answer: DecisionAnswer): Promise<Result<void, string>>;
  /** Approve an agent-proposed subtask (optionally with a different agent) or decline it. */
  approveProposal(taskId: TaskId, agentId: AgentId): Promise<Result<void, string>>;
  declineProposal(taskId: TaskId): Promise<Result<void, string>>;
}

export interface Scheduler {
  /** Called on every relevant event; starts queued tasks while slots are free. Pure policy lives in core. */
  tick(at: IsoTimestamp): Promise<void>;
}

export interface RecoveryService {
  /** Startup: mark active runs interrupted, decide resume vs ask, clean orphans. */
  recover(): Promise<{ readonly interrupted: readonly RunId[] }>;
}

/**
 * Per-agent auth choice (`AgentUserConfig.auth`): which mode, the pasted key's ref, and the non-secret index of a
 * signed-in key (expiry). Persisted with the user's settings. Keys themselves live in the SecretStore.
 */
export interface AgentAuthStore {
  get(agentId: AgentId): import('./settings').AgentUserConfig['auth'] | null;
  put(agentId: AgentId, auth: import('./settings').AgentUserConfig['auth']): void;
}

/** When the user last looked at each task (the task list's unread marker, M6). Settings, never synced. */
export interface TaskSeenStore {
  seenAt(taskId: TaskId): IsoTimestamp | null;
  markSeen(taskId: TaskId, at: IsoTimestamp): void;
}

/** Sidebar organisation per task (Rev 16): pin, snooze, settle, mark unread, delete from the list. Settings, never synced. */
export interface TaskOrganizationStore {
  get(taskId: TaskId): import('./task-view').TaskOrganization;
  update(taskId: TaskId, patch: Partial<import('./task-view').TaskOrganization>): import('./task-view').TaskOrganization;
}

/** Workspace preferences (Rev 16): theme, group by project, sidebar size and sections. */
export interface UiPreferencesStore {
  get(): import('./task-view').UiPreferences;
  set(p: import('./task-view').UiPreferences): void;
}

/** One entry in File → Open recent (paths only, never file contents). */
export interface RecentFolder {
  readonly path: string;
  readonly label: string;
  readonly exists: boolean;
}

/** Recently opened folders (File → Open recent). */
export interface RecentFoldersStore {
  list(): readonly RecentFolder[];
  record(path: string): void;
  clear(): void;
}

/** Labeo chats (parent/child links and routing history). Settings table, never synced. */
export interface LabeoChatStore {
  list(): readonly import('./labeo-chat').LabeoChat[];
  get(id: string): import('./labeo-chat').LabeoChat | null;
  put(chat: import('./labeo-chat').LabeoChat): void;
  remove(id: string): void;
}

