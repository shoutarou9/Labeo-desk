// NotificationService (M7, docs/04 "Notifications"): an outbox consumer that fills the in-app inbox. Each event that
// matters becomes one stored notification, keyed by (chat, type, decision) or (chat, type, run), so repeated status
// events and replays never make a second one. Labeo shows no desktop (OS) notifications: everything stays in the app.
import type { DomainEventEnvelope } from '../../core/types/events';
import type { NotificationCounts, NotificationRecord } from '../../core/types/notification';
import type { Clock, IdFactory, NotificationStore } from '../../core/types/ports';
import type { DecisionId, IsoTimestamp, NotificationId, RunId, TaskId } from '../../core/types/primitives';
import { deriveNotifications, type DerivedNotification } from '../../core/notify/rules';
import type { Uow } from '../orchestrator/run-orchestrator';

/** Turns a notification's codes into its redacted text (infra/notify: copy catalogue + redaction). */
export interface NotificationRenderer {
  render(n: DerivedNotification, ctx: { readonly taskTitle: string; readonly taskFolder: string | null }): { readonly title: string; readonly body: string; readonly copyKey: string };
}

export interface NotifyDeps {
  readonly uow: Uow;
  readonly store: NotificationStore;
  readonly clock: Clock;
  readonly ids: IdFactory;
  readonly render: NotificationRenderer;
  /** Counts changed (task list emphasis, taskbar overlay). */
  readonly onChange?: (counts: NotificationCounts) => void;
}

export class NotificationService {
  constructor(private readonly d: NotifyDeps) {}

  /** Handles one outbox event (at-least-once; idempotent). */
  async handle(env: DomainEventEnvelope): Promise<void> {
    const e = env.event;
    for (const n of deriveNotifications(env, this.lookup())) this.d.store.insert(this.build(n, env.at));
    if (e.type === 'task.transitioned' || e.type.startsWith('decision.')) this.changed();
  }

  private lookup() {
    return {
      decision: (id: DecisionId) => this.d.uow.transaction((tx) => tx.decisions.get(id)),
      latestRunId: (taskId: TaskId) => (this.d.uow.transaction((tx) => tx.tasks.get(taskId)?.runIds.at(-1) ?? null) as RunId | null),
    };
  }

  private build(n: DerivedNotification, at: IsoTimestamp): NotificationRecord {
    const ctx = this.d.uow.transaction((tx) => {
      const task = tx.tasks.get(n.taskId);
      const wsId = task && 'workspaceId' in task.state && task.state.workspaceId ? task.state.workspaceId : task?.runIds.at(-1) ? tx.runs.get(task.runIds.at(-1)!)?.workspaceId ?? null : null;
      const ws = wsId ? tx.workspaces.get(wsId) : null;
      return { taskTitle: task?.title ?? '', taskFolder: ws?.path ?? null };
    });
    const text = this.d.render.render(n, ctx);
    return {
      id: this.d.ids.next<NotificationId>(), sourceKey: n.sourceKey, taskId: n.taskId, kind: n.kind, subject: n.subject,
      title: text.title, body: text.body, copyKey: text.copyKey, focus: n.focus, createdAt: at, readAt: null,
    };
  }

  // ---- inbox ------------------------------------------------------------------------------------------------------

  list(limit = 200): NotificationRecord[] { return this.d.store.list({ limit }); }
  markRead(ids: readonly NotificationId[] | 'all'): void { this.d.store.markRead(ids, this.d.clock.now()); this.changed(); }
  /** The user opened the task: its notifications are read. */
  markTaskRead(taskId: TaskId): void { if (this.d.store.markTaskRead(taskId, this.d.clock.now()) > 0) this.changed(); }

  counts(): NotificationCounts {
    const c = this.d.store.counts();
    const tasksNeedingYou = new Set(this.d.uow.transaction((tx) => tx.decisions.listOpen()).map((x) => x.taskId)).size;
    return { ...c, tasksNeedingYou };
  }

  private changed(): void { this.d.onChange?.(this.counts()); }
}
