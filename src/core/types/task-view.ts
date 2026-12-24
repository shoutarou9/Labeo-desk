import type { AgentAvailability, AgentMark } from './agent';
import type { ModelOption } from './adapter';
import type { ChangeSet } from './changeset';
import type { AnyDecisionRequest } from './decision';
import type { AgentId, IsoTimestamp, ProjectId, RuleSetId, RunId, TaskId } from './primitives';
import type { VendorSignInState } from './signin';
import type { Run, Task } from './task';

/**
 * What the task view shows (M6), built by app/task-view and sent to the renderer over IPC. Read models only: the
 * renderer never sees a key, a token, or a login URL in persisted form. Account email may appear live in Settings
 * only via `agents:accounts` (CLI status/whoami, memory-only; never logged or stored).
 */

/** The seven groups of the task list. */
export type TaskGroup = 'draft' | 'running' | 'needs-decision' | 'waiting' | 'done' | 'failed' | 'cancelled';

/** The task view's controls; each maps to a statechart transition (core/lifecycle/task-controls.ts). */
export interface Controls {
  readonly start: boolean;
  readonly stop: boolean;
  readonly cancel: boolean;
  readonly retry: boolean;
  readonly followUp: boolean;
  readonly openFolder: boolean;
}

export interface TaskSummary {
  readonly id: TaskId;
  readonly title: string;
  readonly projectId: ProjectId;
  readonly projectName: string;
  readonly agentId: AgentId;
  readonly agentName: string;
  readonly status: Task['state']['status'];
  readonly group: TaskGroup;
  readonly lastActivityAt: IsoTimestamp;
  /** When the current run started, while the task is running (optional: older callers and fixtures omit it). */
  readonly runningSince?: IsoTimestamp | null | undefined;
  readonly unread: boolean;
  /** An open decision waits for the user. */
  readonly needsYou: boolean;
  readonly createdAt: IsoTimestamp;
  /** The agent's mark in the UI (Rev 16). */
  readonly agentMark: AgentMark;
  /** Sidebar organisation (Rev 16); never part of the task's state. */
  readonly pinned: boolean;
  readonly snoozedUntil: IsoTimestamp | null;
  /** When the user settled it. Settled while no activity came after this (the renderer compares with lastActivityAt). */
  readonly settledAt: IsoTimestamp | null;
}

/**
 * How the user organises the sidebar (Rev 16), per task. List organisation only: it never changes a task, run or
 * decision. `deletedAt` hides a finished task from every list; nothing is erased.
 */
export interface TaskOrganization {
  readonly pinned: boolean;
  readonly snoozedUntil: IsoTimestamp | null;
  readonly settledAt: IsoTimestamp | null;
  /** "Mark as unread": shown unread until the task is opened again. */
  readonly markedUnread: boolean;
  readonly deletedAt: IsoTimestamp | null;
}
export const NO_ORGANIZATION: TaskOrganization = { pinned: false, snoozedUntil: null, settledAt: null, markedUnread: false, deletedAt: null };

/** Workspace preferences (Rev 16). Stored by main (settings key `ui-prefs`). */
export interface UiPreferences {
  readonly theme: 'dark' | 'light' | 'system';
  /** Kept so older saved preferences still validate. The chat now fills the space beside the agent list. */
  readonly chatWidth: number;
  /** Ctrl+B: the chat is hidden. */
  readonly chatHidden: boolean;
  /** Most recently used project (for Home / New chat). Null until the user opens a project. */
  readonly lastProjectId: string | null;
  /** Per agent: the model last picked, the default for that agent's new chats. */
  readonly lastModelByAgent?: Readonly<Record<string, string | null>> | undefined;
  /** Per agent: the effort last picked, the default for that agent's new chats (when the model offers it). */
  readonly lastEffortByAgent?: Readonly<Record<string, string | null>> | undefined;
  /** Settings → Agents: the agent new chats start with (normal-tier work). Absent/not connected = the first connected agent. */
  readonly implementationAgent?: string | null | undefined;
  /** Folders the chat should change, kept per project so they survive quitting the app. `active` is one of `paths`. */
  readonly openFoldersByProject?: Readonly<Record<string, { readonly paths: readonly string[]; readonly active: string | null }>> | undefined;
  /** Project folders shown in the sidebar, in the order they were added. Empty means the user closed them all. */
  readonly openProjectIds?: readonly string[] | undefined;
  /** When true, Claude Code runs skip command/edit confirmation (bypass). Default false. AskUserQuestion still waits. */
  readonly autoApprovePermissions?: boolean | undefined;
}
export const DEFAULT_UI_PREFERENCES: UiPreferences = { theme: 'dark', chatWidth: 380, chatHidden: false, lastProjectId: null, autoApprovePermissions: false };
/** The keys a stored preferences document may carry (older ones, e.g. the left sidebar's, are dropped on read). */
export const UI_PREFERENCE_KEYS: readonly (keyof UiPreferences)[] = [
  'theme', 'chatWidth', 'chatHidden', 'lastProjectId', 'lastModelByAgent', 'lastEffortByAgent', 'implementationAgent', 'openFoldersByProject', 'openProjectIds', 'autoApprovePermissions',
];

/** One turn's checkpointed files (restore / diff). */
export interface CheckpointTurnView {
  readonly turnId: string;
  readonly runId: RunId | null;
  readonly createdAt: IsoTimestamp;
  readonly files: readonly { readonly path: string; readonly kind: 'modified' | 'created' | 'deleted' | 'renamed' | 'not-checkpointed'; readonly reason?: string; readonly from?: string; readonly to?: string }[];
}

/** The "Review changes" bar: the latest turn's changed files with lines added / removed (original vs now). */
export interface TurnChangesView {
  readonly turnId: string;
  readonly files: readonly { readonly path: string; readonly kind: CheckpointTurnView['files'][number]['kind']; readonly add: number; readonly del: number }[];
}

export interface RunView {
  readonly id: RunId;
  readonly sequence: number;
  readonly purpose: Run['purpose'];
  readonly status: Run['state']['status'];
  readonly since: IsoTimestamp;
  readonly usage: { readonly inputTokens: number | null; readonly outputTokens: number | null; readonly costUsd: number | null } | null;
  readonly authMode: Run['startedWith']['authMode'];
  readonly apiKeySource: Run['startedWith']['apiKeySource'];
  readonly failure: string | null;
  /** The original error text behind `failure` (agent/SDK message or why the start was blocked), scrubbed. */
  readonly failureDetail: string | null;
  /** The agent and model this run actually used (failover / a model pick on another agent can change the agent). */
  readonly ran?: { readonly agentId: AgentId; readonly agentName: string; readonly agentMark: AgentMark; readonly model: string | null } | undefined;
}

export interface TaskDetail {
  readonly summary: TaskSummary;
  readonly task: Task;
  readonly runs: readonly RunView[];
  readonly decisions: readonly AnyDecisionRequest[];
  readonly workspace: { readonly path: string; readonly branch: string; readonly baseBranch: string; readonly released: boolean } | null;
  /** What the latest turn with file changes changed (null when no turn changed files). */
  readonly changeSet: ChangeSet | null;
  /** Checkpoint turns of this chat, oldest first: per-turn changed files and restore. */
  readonly checkpoints: readonly CheckpointTurnView[];
  readonly liveRunId: RunId | null;
  readonly controls: Controls;
  /** When the project has git: current branch name for the header (info only). */
  readonly gitBranch: string | null;
  /** The chat agent's model menu (first = its default); `task.model` is the chat's current pick. */
  readonly models?: readonly ModelOption[] | undefined;
}

export interface NewTaskRequest {
  readonly projectId: ProjectId;
  readonly agentId: AgentId;
  readonly title: string;
  readonly instruction: string;
  readonly ruleSetIds: readonly RuleSetId[];
  readonly start: boolean;
  /** The model for the chat's turns; null/absent = the agent's default. */
  readonly model?: string | null | undefined;
  /** The reasoning effort for that model; null/absent = the model's default. */
  readonly effort?: string | null | undefined;
  /** Staged attachment tokens (main holds the files); they go with the first run. */
  readonly attachments?: readonly string[] | undefined;
}

export interface AgentView {
  readonly id: AgentId;
  /** True when this agent has an https usage page main can open. */
  readonly hasUsagePage?: boolean;
  readonly displayName: string;
  readonly mark: AgentMark;
  /** The composer's model menu (first = the agent's default). */
  readonly models: readonly ModelOption[];
  readonly availability: AgentAvailability | null; // null = not probed yet
  readonly auth: {
    readonly mode: 'api-key' | 'subscription-login' | null;
    readonly hasPastedKey: boolean;
    /** A key from "Sign in with Cursor" is saved (never the key itself). Optional: an older main may not send it. */
    readonly hasSignedInKey?: boolean;
    readonly offersSignIn: boolean;
    readonly signIn: VendorSignInState;
    /** Adapter can fetch CLI account info for the Account row (Cursor / Claude Code). */
    readonly offersAccount: boolean;
    /** Account row can sign the CLI in/out with the vendor's official commands (Claude Code `claude auth login|logout`). */
    readonly offersAccountSession: boolean;
    /** The agent's official CLI status check reported a logged-in account (session memory only). */
    readonly cliSignedIn: boolean;
    /** The CLI's own login may be used in this build (always for Claude: `cleared`; pending modes: staging only). */
    readonly subscriptionAllowed: boolean;
    readonly subscriptionLoginCommand: string | null;
  };
}
