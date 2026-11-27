// Scheduler (M6): starts queued tasks. Started tasks, retries, follow-ups, answered questions (resume runs) and
// recovery all become `queued`; this picks them up, oldest first, within a concurrency limit, honouring `notBefore`.
import type { Clock } from '../../core/types/ports';
import type { TaskId } from '../../core/types/primitives';
import type { Uow } from '../orchestrator/run-orchestrator';

export class Scheduler {
  private readonly running = new Set<TaskId>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private idleWaiters: (() => void)[] = [];

  constructor(private readonly d: {
    readonly uow: Uow;
    readonly clock: Clock;
    readonly run: (taskId: TaskId) => Promise<unknown>;
    /** Agent processes at once, across all projects (settings `concurrency.maxRunsTotal`). */
    readonly maxRunsTotal: number;
    readonly onError?: (taskId: TaskId, e: unknown) => void;
  }) {}

  /** Re-checks the queue every few seconds (scheduled retries) until `stop`. Call `kick` after any task change. */
  start(everyMs = 2000): void { if (!this.timer) this.timer = setInterval(() => this.kick(), everyMs); this.kick(); }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  kick(): void {
    const now = Date.parse(this.d.clock.now());
    const queued = this.d.uow.transaction((tx) => tx.tasks.listActive())
      .filter((t) => t.state.status === 'queued' && !this.running.has(t.id) && (t.state.notBefore === null || Date.parse(t.state.notBefore) <= now))
      .sort((a, b) => (a.state.since < b.state.since ? -1 : 1));
    for (const t of queued) {
      if (this.running.size >= this.d.maxRunsTotal) break;
      this.running.add(t.id);
      void this.d.run(t.id)
        .catch((e: unknown) => this.d.onError?.(t.id, e))
        .finally(() => { this.running.delete(t.id); this.kick(); this.checkIdle(); });
    }
    this.checkIdle();
  }

  /** Task ids with a run in progress right now. */
  active(): readonly TaskId[] { return [...this.running]; }

  /** Resolves when nothing runs and nothing startable is queued (tests). */
  idle(): Promise<void> {
    return new Promise((r) => { this.idleWaiters.push(r); this.checkIdle(); });
  }

  private checkIdle(): void {
    if (this.running.size > 0) return;
    const now = Date.parse(this.d.clock.now());
    const startable = this.d.uow.transaction((tx) => tx.tasks.listActive()).some((t) => t.state.status === 'queued' && (t.state.notBefore === null || Date.parse(t.state.notBefore) <= now));
    if (startable) return;
    for (const w of this.idleWaiters.splice(0)) w();
  }
}
