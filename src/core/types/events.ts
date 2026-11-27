import type {
  AgentId,
  ChangeSetId,
  DecisionId,
  EventId,
  IsoTimestamp,
  ProjectId,
  RunId,
  TaskId,
  WorkspaceId,
} from './primitives';
import type { RunState, TaskState } from './task';
import type { AgentAvailability } from './agent';
import type { VendorSignInStatus } from './signin';
import type { SavedAttachment } from './attachment';

/**
 * Domain events. Each state change is written to the database together with its event in one SQLite
 * transaction (transactional outbox). Subscribers (UI push, notifications, preview, summaries) read the
 * outbox, so a crash between "state changed" and "user notified" cannot lose the notification.
 */
export interface DomainEventEnvelope {
  readonly id: EventId;
  /** Monotonic per database; subscribers persist the last sequence they handled. */
  readonly sequence: number;
  readonly at: IsoTimestamp;
  readonly event: DomainEvent;
}

export type DomainEvent =
  | { readonly type: 'project.added'; readonly projectId: ProjectId }
  | { readonly type: 'project.removed'; readonly projectId: ProjectId }
  | { readonly type: 'task.created'; readonly taskId: TaskId; readonly projectId: ProjectId }
  /** Rev 16: the user renamed the task (sidebar). Its state is unchanged. */
  | { readonly type: 'task.renamed'; readonly taskId: TaskId }
  /** The user deleted the chat: its records and Labeo-side files are gone (the project folder is never touched). */
  | { readonly type: 'task.deleted'; readonly taskId: TaskId }
  | { readonly type: 'subtask.proposed'; readonly taskId: TaskId; readonly parentTaskId: TaskId; readonly byRunId: RunId }
  | { readonly type: 'task.transitioned'; readonly taskId: TaskId; readonly from: TaskState['status']; readonly to: TaskState }
  | { readonly type: 'run.transitioned'; readonly runId: RunId; readonly taskId: TaskId; readonly from: RunState['status'] | null; readonly to: RunState }
  | {
      /** Not persisted to the outbox; live only (kept in the transcript). */
      readonly type: 'run.activity';
      readonly runId: RunId;
      readonly label: string;
      /** `agent-stream`: derived from the agent's own events. `labeo-mcp`: the agent called labeo_report_progress (a claim). */
      readonly source: 'agent-stream' | 'labeo-mcp';
      readonly step: { readonly index: number; readonly total: number } | null;
    }
  | { readonly type: 'changeset.created'; readonly changeSetId: ChangeSetId; readonly runId: RunId; readonly taskId: TaskId }
  | { readonly type: 'explanation.updated'; readonly runId: RunId; readonly taskId: TaskId }
  | { readonly type: 'decision.opened'; readonly decisionId: DecisionId; readonly taskId: TaskId }
  | { readonly type: 'decision.closed'; readonly decisionId: DecisionId; readonly taskId: TaskId }
  | { readonly type: 'workspace.released'; readonly workspaceId: WorkspaceId }
  | { readonly type: 'agent.availability-changed'; readonly agentId: AgentId; readonly availability: AgentAvailability }
  /** Labeo-run vendor sign-in (Cursor) changed state. Status only: never the login URL, key or email. */
  | { readonly type: 'agent.sign-in-changed'; readonly agentId: AgentId; readonly status: VendorSignInStatus }
  | { readonly type: 'app.recovered'; readonly interruptedRunIds: readonly RunId[] }
  /** A Labeo chat changed (new message, handoff, choice, rename, delete). Its child chats send their own task events. */
  | { readonly type: 'labeo-chat.updated'; readonly chatId: string };

export type DomainEventType = DomainEvent['type'];

/**
 * One line of a run's live view (M6), persisted per run so the view survives an app restart or a recovery.
 * Live only: never in the outbox. `source`: `agent-stream` = derived from the agent's own events; `labeo-mcp` = the agent
 * called `labeo_report_progress` (shown as the agent's claim); `labeo` = Labeo's own status lines; `user` = the user's
 * follow-up message that started the run (shown as a "You" bubble in the chat thread).
 */
export interface ActivityEntry {
  readonly runId: RunId;
  readonly taskId: TaskId;
  /** Per run, starting at 1, gapless. The view asks for entries after the last one it has. */
  readonly seq: number;
  readonly at: IsoTimestamp;
  readonly kind: 'message' | 'tool' | 'files' | 'progress' | 'decision' | 'status';
  readonly source: 'agent-stream' | 'labeo-mcp' | 'labeo' | 'user';
  readonly text: string;
  readonly paths: readonly string[];
  readonly step: { readonly index: number; readonly total: number } | null;
  /**
   * Files the user attached to the message that started this run (on the user's message line, or for a first run on its
   * start line). Paths are relative to `runs/<runId>/`, so a chat reloads with its attachments.
   */
  readonly attachments?: readonly SavedAttachment[];
  /** A file edit's lines added / removed (compact file row). */
  readonly lines?: { readonly add: number; readonly del: number };
}
