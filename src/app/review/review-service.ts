// Review (docs/06 revised): agents edit the project folder directly. There is no merge/import step.
// Follow-ups continue the session; per-turn checkpoints (CheckpointStore) are the safety net for restore.
import type { Clock, IdFactory } from '../../core/types/ports';
import type { AgentSessionRef, Result, TaskId, WorkspaceId } from '../../core/types/primitives';
import type { Run } from '../../core/types/task';
import { applyTask, type ActivityInput, type Uow } from '../orchestrator/run-orchestrator';

export class ReviewService {
  constructor(private readonly d: {
    readonly uow: Uow;
    readonly clock: Clock;
    readonly ids: IdFactory;
    readonly live?: { publish(e: ActivityInput): void };
  }) {}

  private load(taskId: TaskId) {
    return this.d.uow.transaction((tx) => {
      const task = tx.tasks.get(taskId);
      if (!task) return null;
      const project = tx.projects.get(task.projectId);
      const lastRunId = task.runIds.at(-1) ?? null;
      return project ? { task, project, lastRunId } : null;
    });
  }
  /** Session and folder a follow-up would continue. Does not change the task. */
  plan(taskId: TaskId): Result<{ readonly resumeSession: AgentSessionRef | null; readonly workspaceId: WorkspaceId }, string> {
    const ctx = this.load(taskId);
    const s = ctx?.task.state;
    if (!ctx || !s || !(s.status === 'review' || s.status === 'done' || s.status === 'failed')) return { ok: false, error: 'chat is busy' };
    const runs = this.d.uow.transaction((tx) => ctx.task.runIds.map((id) => tx.runs.get(id)).filter((r): r is NonNullable<typeof r> => r !== null));
    // The chat's agent session: the newest finished turn that reported one. Stored on the run when the agent starts
    // (Claude Code: SDK session_id; Cursor: agent id), and passed back as `resume` so the agent keeps the context.
    const session = sessionToResume(runs);
    const wsId = ('workspaceId' in s ? s.workspaceId : null) ?? runs.at(-1)?.workspaceId ?? null;
    if (!wsId) return { ok: false, error: 'no workspace' };
    return { ok: true, value: { resumeSession: session, workspaceId: wsId } };
  }

  /** A follow-up: the next run continues the agent's session when it can, with the user's message. */
  async requestChanges(taskId: TaskId, message: string): Promise<Result<void, string>> {
    const plan = this.plan(taskId);
    if (!plan.ok) return plan;
    await this.d.uow.write((tx) => applyTask(tx, taskId, { type: 'request-changes', message, resumeSession: plan.value.resumeSession, workspaceId: plan.value.workspaceId }, this.d.clock.now()));
    return { ok: true, value: undefined };
  }
}

/** The newest agent session a follow-up can resume, or null (the next turn then starts fresh with the chat as context). */
export function sessionToResume(runs: readonly Run[]): AgentSessionRef | null {
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = runs[i]!;
    if (r.startedWith.capabilities.resumeSession !== 'yes') continue;
    const st = r.state;
    if ((st.status === 'succeeded' || st.status === 'failed' || st.status === 'cancelled' || st.status === 'interrupted') && st.sessionRef) return st.sessionRef;
  }
  return null;
}
