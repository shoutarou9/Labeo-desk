// Notification rules (M7). Pure: which domain events become inbox notifications. Progress, streaming and intermediate
// status never do; only a chat that needs an answer, a finished / failed run, or a recovered run.
import type { AnyDecisionRequest, DecisionPrompt } from '../types/decision';
import type { DomainEventEnvelope } from '../types/events';
import type { DecisionSummary, NotificationFocus, NotificationKind, NotificationSubject } from '../types/notification';
import type { DecisionId, RunId, TaskId } from '../types/primitives';

/** What the rules need to read besides the event (the app answers from the database). */
export interface NotifyLookup {
  decision(id: DecisionId): AnyDecisionRequest | null;
  /** The chat's latest run (the run an end-of-turn question or a result belongs to). */
  latestRunId?(taskId: TaskId): RunId | null;
}

/**
 * Dedupe keys. A notification is about (chat, type, decision) — or (chat, type, run) for a result — never about one
 * status event: the same question reported again (status flapping, `waiting` after `needs you`, an outbox replay) maps
 * onto the notification it already made.
 */
export const askKey = (taskId: TaskId, decisionId: DecisionId) => `ask:${taskId}:${decisionId}`;
export const finishKey = (taskId: TaskId, runId: RunId | null, fallback: string) => `finish:${taskId}:${runId ?? fallback}`;

/** A notification before it is rendered into text. */
export interface DerivedNotification {
  readonly sourceKey: string;
  readonly taskId: TaskId;
  readonly kind: NotificationKind;
  readonly subject: NotificationSubject;
  readonly focus: NotificationFocus;
}

/**
 * The notifications one outbox event produces (zero or one), keyed by what they are about (see `askKey`), so repeated
 * status events and replays (the outbox is at-least-once) never make a second one.
 */
export function deriveNotifications(env: DomainEventEnvelope, lookup: NotifyLookup): DerivedNotification[] {
  const e = env.event;
  if (e.type !== 'task.transitioned') return [];
  const to = e.to;
  const taskId = e.taskId;
  const run = () => lookup.latestRunId?.(taskId) ?? null;
  switch (to.status) {
    case 'needs-decision': {
      const d = lookup.decision(to.decisionId);
      if (!d || d.status.state !== 'open') return []; // answered or withdrawn before we got here: nothing to ask
      const p = d.prompt;
      // A question still open after the agent stopped waiting (end of turn, or its Labeo MCP wait turned `pending`).
      if (to.waitingRunId === null && (p.kind === 'question' || p.kind === 'choice')) {
        return [{ sourceKey: askKey(taskId, d.id), taskId, kind: 'waiting', subject: { kind: 'waiting', decisionId: d.id, question: p.text }, focus: 'decision' }];
      }
      return [{ sourceKey: askKey(taskId, d.id), taskId, kind: 'decision', subject: { kind: 'decision', decisionId: d.id, decisionKind: p.kind, what: summarizePrompt(p) }, focus: 'decision' }];
    }
    case 'review':
      return [{ sourceKey: finishKey(taskId, run(), env.id), taskId, kind: 'done', subject: { kind: 'done', result: 'changes' }, focus: 'result' }];
    case 'done':
      return [{ sourceKey: finishKey(taskId, run(), env.id), taskId, kind: 'done', subject: { kind: 'done', result: 'no-changes' }, focus: 'result' }];
    case 'failed':
      return [{ sourceKey: finishKey(taskId, run(), env.id), taskId, kind: 'failed', subject: { kind: 'failed', failure: to.failure.kind }, focus: 'result' }];
    case 'interrupted':
      if (to.runId === null) return []; // no run was active: nothing to resume
      return [{ sourceKey: `recovered:${taskId}:${to.runId}`, taskId, kind: 'recovered', subject: { kind: 'recovered' }, focus: 'decision' }];
    default:
      return [];
  }
}

/** Shell tools whose permission prompt is a command line. */
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

export function summarizePrompt(p: DecisionPrompt): DecisionSummary {
  switch (p.kind) {
    case 'permission': return SHELL_TOOLS.has(p.tool) ? { kind: 'command', command: p.detail } : { kind: 'tool', tool: p.tool };
    case 'question':
    case 'choice': return { kind: 'question', text: p.text };
    case 'recovery': return { kind: 'recovery' };
  }
}
