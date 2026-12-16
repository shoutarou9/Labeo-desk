import type { Clock, IdFactory } from '../../core/types/ports';
import type { AgentId, ProjectId, Result, TaskId } from '../../core/types/primitives';
import type { RetryPolicy, Task } from '../../core/types/task';
import type { Uow } from '../orchestrator/run-orchestrator';

export const DEFAULT_RETRY: RetryPolicy = { maxAttempts: 1, backoff: { kind: 'none' }, retryOn: [] };

/** Creating tasks (M2: headless; the task view arrives in M6). A new task is queued for its first run. */
export class TaskService {
  constructor(private readonly d: { readonly uow: Uow; readonly clock: Clock; readonly ids: IdFactory }) {}

  async create(req: { readonly projectId: ProjectId; readonly agentId: AgentId; readonly instruction: string; readonly title?: string }): Promise<Result<Task, 'project-not-found'>> {
    return this.d.uow.write((tx) => {
      const project = tx.projects.get(req.projectId);
      if (!project) return { ok: false, error: 'project-not-found' };
      const at = this.d.clock.now();
      const task: Task = {
        id: this.d.ids.next<TaskId>(), projectId: project.id, title: req.title ?? req.instruction.slice(0, 60), instruction: req.instruction,
        agentId: req.agentId, origin: { kind: 'user' }, baseBranch: project.defaultBaseBranch, extraRuleSetIds: [],
        retryPolicy: DEFAULT_RETRY, priority: 'normal', createdAt: at, runIds: [], revision: 1,
        state: { status: 'queued', since: at, next: { kind: 'first' }, notBefore: null },
      };
      tx.tasks.put(task, null);
      tx.appendEvent({ type: 'task.created', taskId: task.id, projectId: project.id });
      return { ok: true, value: task };
    });
  }
}
