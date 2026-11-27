import type { DecisionId, IsoTimestamp, NotificationId, TaskId } from './primitives';
import type { DecisionKind } from './decision';
import type { Failure } from './task';

/**
 * Notifications (M7, docs/12). The user never misses a moment where Labeo needs them or a task finishes, without being
 * spammed. Notifications are derived from domain events in the outbox (never created ad hoc by UI code), stored with the
 * event they came from (so a replay never makes a second one) and shown in the in-app inbox only. Labeo never shows
 * desktop (OS) notifications.
 */

/** What happened, as the user sees it. */
export type NotificationKind =
  /** Labeo needs an answer: a permission prompt, a Labeo MCP question, a merge conflict, a recovery choice. */
  | 'decision'
  /** A question is open but the agent stopped waiting: it ended its turn (or its wait turned `pending`). */
  | 'waiting'
  /** A Labeo MCP question is about to reach the agent's wait limit (Claude 9 min, Cursor 45 s): one reminder. */
  | 'reminder'
  /** The run finished: ready to review, or done with no changes. */
  | 'done'
  | 'failed'
  /** Labeo closed during the run (crash, kill, reboot); startup recovery stopped it. */
  | 'recovered';

export const NOTIFICATION_KINDS: readonly NotificationKind[] = ['decision', 'waiting', 'reminder', 'done', 'failed', 'recovered'];

/** Where a click takes the user: the task, scrolled to its decision or its result; or the inbox. */
export type NotificationFocus = 'decision' | 'result' | 'inbox';

/** What a notification is about, in codes (the copy catalogue renders text from these; docs/04 "User-facing words"). */
export type NotificationSubject =
  | { readonly kind: 'decision'; readonly decisionId: DecisionId; readonly decisionKind: DecisionKind; readonly what: DecisionSummary }
  | { readonly kind: 'waiting'; readonly decisionId: DecisionId; readonly question: string }
  | { readonly kind: 'reminder'; readonly decisionId: DecisionId; readonly secondsLeft: number }
  | { readonly kind: 'done'; readonly result: 'changes' | 'no-changes' }
  | { readonly kind: 'failed'; readonly failure: Failure['kind'] }
  | { readonly kind: 'recovered' };

/** The decision in a few words, before redaction. Paths are kept only inside the task folder (core/notify). */
export type DecisionSummary =
  | { readonly kind: 'command'; readonly command: string }
  | { readonly kind: 'tool'; readonly tool: string }
  | { readonly kind: 'question'; readonly text: string }
  | { readonly kind: 'recovery' };

export interface NotificationRecord {
  readonly id: NotificationId;
  /** The outbox event (or reminder) it came from; unique, so a replayed event never makes a second notification. */
  readonly sourceKey: string;
  readonly taskId: TaskId;
  readonly kind: NotificationKind;
  readonly subject: NotificationSubject;
  /** Rendered once from the copy catalogue and redacted: title ≤ 40 chars (the task name shortened to fit), body ≤ 90. */
  readonly title: string;
  readonly body: string;
  readonly copyKey: string;
  readonly focus: NotificationFocus;
  readonly createdAt: IsoTimestamp;
  readonly readAt: IsoTimestamp | null;
}

/** Unread notifications per task (chat row emphasis), and how many tasks need the user (taskbar overlay). */
export interface NotificationCounts {
  readonly unread: number;
  readonly unreadByTask: { readonly [taskId: string]: number };
  readonly tasksNeedingYou: number;
}
