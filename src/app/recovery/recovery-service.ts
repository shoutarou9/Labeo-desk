import type { AgentAdapter } from '../../core/types/adapter';
import type { AnyDecisionRequest } from '../../core/types/decision';
import type { Clock, IdFactory, RecoveryService, WorkspaceManager } from '../../core/types/ports';
import type { AbsolutePath, BranchName, DecisionId, RunId, TaskId } from '../../core/types/primitives';
import type { Task } from '../../core/types/task';
import { reduceRun } from '../../core/lifecycle/run-reducer';
import { reduceTask } from '../../core/lifecycle/task-reducer';
import type { Uow } from '../orchestrator/run-orchestrator';

export interface RecoveryDeps {
  readonly uow: Uow;
  readonly workspaces: WorkspaceManager;
  readonly adapters: { get(id: Task['agentId']): AgentAdapter | null };
  readonly clock: Clock;
  readonly ids: IdFactory;
  /** Resume an interrupted run's agent session automatically when possible. Default: ask the user. */
  readonly autoResume: boolean;
}

export interface RecoveryReport {
  readonly interrupted: readonly RunId[];
  readonly snapshots: readonly { readonly runId: RunId; readonly changed: boolean }[];
  readonly orphans: readonly { readonly path: AbsolutePath; readonly branch: BranchName }[];
}

/**
 * Startup recovery (docs/03 "Crash recovery"). Assumes no agent process survived (the supervisor dies with Labeo),
 * so every run found in an active state is interrupted, its partial work is snapshotted, and the task either
 * resumes automatically or asks the user.
 */
export class Recovery implements RecoveryService {
  constructor(private readonly d: RecoveryDeps) {}

  async recover(): Promise<RecoveryReport> {
    const { uow, clock } = this.d;
    const interrupted: RunId[] = [];
    const snapshots: { runId: RunId; changed: boolean }[] = [];

    // Runs that were active when Labeo died.
    const runs = uow.transaction((tx) => tx.runs.listNonTerminal());
    for (const run of runs) {
      const lastActive = run.state.status;
      if (lastActive === 'succeeded' || lastActive === 'failed' || lastActive === 'cancelled' || lastActive === 'interrupted') continue;
      const sessionRef = 'sessionRef' in run.state ? run.state.sessionRef : null;
      await uow.write((tx) => {
        const r = reduceRun(run.state as never, { type: 'crash-detected' }, clock.now()) as { ok: boolean; value: typeof run.state };
        if (!r.ok) throw new Error(`run ${run.id}: cannot mark interrupted`);
        tx.runs.put({ ...run, state: r.value }, tx.runs.revisionOf(run.id));
        tx.appendEvent({ type: 'run.transitioned', runId: run.id, taskId: run.taskId, from: lastActive, to: r.value });
      });
      interrupted.push(run.id);

      // Partial work is kept: checkpoint whatever the agent left in the project folder.
      const ws = uow.transaction((tx) => tx.workspaces.get(run.workspaceId));
      if (ws) {
        const s = await this.d.workspaces.snapshot(ws, 'labeo: wip after interruption', run.id);
        snapshots.push({ runId: run.id, changed: s.ok && s.value.changed });
        if (s.ok) await uow.write((tx) => { tx.workspaces.put({ ...ws, state: { status: 'ready', since: clock.now(), headSha: s.value.sha } }, tx.workspaces.revisionOf(ws.id)); });
      }

      const task = uow.transaction((tx) => tx.tasks.get(run.taskId));
      if (!task || (task.state.status !== 'running' && task.state.status !== 'needs-decision')) continue;
      const adapter = this.d.adapters.get(task.agentId);
      // Whether the agent can resume is part of what the run started with (capabilities are per agent version).
      const canResume = adapter !== null && sessionRef !== null && ws !== null && run.startedWith.capabilities.resumeSession === 'yes';
      await uow.write((tx) => {
        // Live decisions die with their process.
        for (const d of tx.decisions.listOpen()) {
          if ((d.origin.kind === 'agent-live' || d.origin.kind === 'labeo-mcp') && d.origin.runId === run.id) { // the waiting process or MCP call is gone
            tx.decisions.put({ ...d, status: { state: 'void', reason: 'superseded', at: clock.now() } } as AnyDecisionRequest, tx.decisions.revisionOf(d.id));
            tx.appendEvent({ type: 'decision.closed', decisionId: d.id, taskId: d.taskId });
          }
        }
        this.applyTask(tx, task.id, { type: 'crash-detected', runId: run.id });
        if (canResume && this.d.autoResume && ws && sessionRef) {
          this.applyTask(tx, task.id, { type: 'recovery-decided', outcome: { kind: 'auto-resume', next: { kind: 'recover', workspaceId: ws.id, interruptedRunId: run.id, resumeSession: sessionRef } } });
        } else {
          const decisionId = this.d.ids.next<DecisionId>();
          const req = {
            id: decisionId, taskId: task.id, origin: { kind: 'system' },
            prompt: { kind: 'recovery', interruptedRunId: run.id, canResumeSession: canResume, hasPartialChanges: snapshots.at(-1)?.changed ?? false },
            explanation: null, status: { state: 'open' }, createdAt: clock.now(),
          } as AnyDecisionRequest;
          tx.decisions.put(req, null);
          tx.appendEvent({ type: 'decision.opened', decisionId, taskId: task.id });
          this.applyTask(tx, task.id, { type: 'recovery-decided', outcome: { kind: 'ask-user', decisionId } });
        }
      });
    }

    // 3. Orphans: Labeo worktrees no active task's workspace points to. Listed for the user, never deleted here.
    const livePaths = new Set(uow.transaction((tx) => tx.tasks.listActive().flatMap((t) => {
      const id = 'workspaceId' in t.state ? t.state.workspaceId : null;
      const ws = id ? tx.workspaces.get(id) : null;
      return ws ? [ws.path.toLowerCase()] : [];
    })));
    const orphans: { path: AbsolutePath; branch: BranchName }[] = [];
    for (const p of uow.transaction((tx) => tx.projects.list())) {
      for (const o of await this.d.workspaces.findOrphans(p)) if (!livePaths.has(o.path.toLowerCase())) orphans.push(o);
    }
    await uow.write((tx) => tx.appendEvent({ type: 'app.recovered', interruptedRunIds: interrupted }));
    return { interrupted, snapshots, orphans };
  }

  private applyTask(tx: Parameters<Parameters<Uow['transaction']>[0]>[0], taskId: TaskId, event: Parameters<typeof reduceTask>[1]): void {
    const task = tx.tasks.get(taskId);
    if (!task) throw new Error(`task ${taskId} not found`);
    const r = reduceTask(task.state as never, event, this.d.clock.now()) as { ok: true; value: Task['state'] } | { ok: false; error: { message: string } };
    if (!r.ok) throw new Error(r.error.message);
    const rev = tx.tasks.revisionOf(taskId);
    tx.tasks.put({ ...task, state: r.value, revision: (rev ?? 0) + 1 }, rev);
    tx.appendEvent({ type: 'task.transitioned', taskId, from: task.state.status, to: r.value });
  }
}
