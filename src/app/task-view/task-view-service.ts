// The task view's application service (M6): queries for the list, the detail, the live view and the result, and
// every task command. A command runs only when its control is enabled (shared/task-view/model.ts, which mirrors the
// statechart), so the UI and the reducer can never disagree.
import type { AgentAdapter } from '../../core/types/adapter';
import type { AnyDecisionRequest, DecisionAnswer } from '../../core/types/decision';
import type { ActivityEntry } from '../../core/types/events';
import type { ChangeSet } from '../../core/types/changeset';
import type { Clock, IdFactory, TaskOrganizationStore, TaskSeenStore } from '../../core/types/ports';
import type { AbsolutePath, AgentId, DecisionId, IsoTimestamp, ProjectId, Result, RuleSetId, RunId, TaskId } from '../../core/types/primitives';
import type { Run, Task, TaskEvent } from '../../core/types/task';
import type { AgentCapabilities } from '../../core/types/agent';
import { controlsFor, GROUP_OF, type ControlName } from '../../core/lifecycle/task-controls';
import type { NewTaskRequest, RunView, TaskDetail, TaskSummary } from '../../core/types/task-view';
import type { CheckpointStore } from '../../core/types/checkpoint';
import type { CheckpointTurnView, TurnChangesView } from '../../core/types/task-view';

export type { NewTaskRequest, RunView, TaskDetail, TaskSummary };

export interface RustTaskOps {
  transition(taskId: TaskId, event: TaskEvent): Promise<boolean>;
  cancelIdle(taskId: TaskId): Promise<boolean>;
  remove(taskId: TaskId): Promise<boolean>;
  create(req: NewTaskRequest): Promise<{ kind: 'saved'; id: string } | { kind: 'rejected'; error: 'project-not-found' | 'agent-not-found' | 'empty' } | { kind: 'failed' }>;
  setModel(taskId: TaskId, model: string | null): Promise<RustSave>;
  setEffort(taskId: TaskId, effort: string | null): Promise<RustSave>;
}
import { applyTask, rustAnswered, rustWrote, type RustRunStart, type RustSave, type Uow } from '../orchestrator/run-orchestrator';
import type { ReviewService } from '../review/review-service';
import { DEFAULT_RETRY } from '../tasks/task-service';


export class TaskViewService {
  constructor(private readonly d: {
    readonly uow: Uow;
    readonly clock: Clock;
    readonly ids: IdFactory;
    readonly adapters: { get(id: AgentId): AgentAdapter | null };
    readonly orchestrator: {
      answer(decisionId: DecisionId, answer: DecisionAnswer): Promise<boolean>;
      stop(runId: RunId): Promise<boolean>;
      cancel(runId: RunId): Promise<void>;
      isLive(runId: RunId): boolean;
    };
    readonly review: ReviewService;
    readonly activity: { read(runId: RunId, afterSeq?: number): ActivityEntry[]; lastAt(runId: RunId): IsoTimestamp | null; removeRun(runId: RunId): void };
    readonly checkpoints: CheckpointStore;
    readonly seen: TaskSeenStore;
    /** Sidebar organisation (Rev 16): the unread flag, and hiding a deleted chat. */
    readonly org: TaskOrganizationStore;
    /** Capabilities of each agent from its last probe (main caches them). */
    readonly capabilitiesOf: (agentId: AgentId) => AgentCapabilities | null;
    /** The project's current git branch for the header (infra reads git); absent = not shown. */
    readonly currentBranch?: (projectRoot: string) => Promise<string | null>;
    readonly release: (taskId: TaskId) => Promise<void>;
    /** Something changed that the scheduler should look at (a task became queued). */
    readonly kick: () => void;
    /** Tauri: Rust applies the transition, the void-and-cancel, or the record delete. Absent: this process does. */
    readonly rustTasks?: RustTaskOps;
    /** Tauri: Rust saves a recovery answer. Absent: this process does. */
    readonly rustRunStart?: RustRunStart;
    readonly onSaveError?: (message: string, error: unknown) => void;
    /** Chat attachments: staged files handed to the task's next run. */
    readonly attachments?: { assign(taskId: TaskId, tokens: readonly string[]): number };
    /** A new chat was created (before the scheduler is kicked): main pins its edit mode to the Settings default. */
    readonly onCreated?: (taskId: TaskId) => void;
  }) {}

  // ---- queries ------------------------------------------------------------------------------------------------

  list(): TaskSummary[] {
    const { tasks, projects, open } = this.d.uow.transaction((tx) => {
      const ps = tx.projects.list();
      return { projects: ps, tasks: ps.flatMap((p) => tx.tasks.listByProject(p.id)), open: tx.decisions.listOpen() };
    });
    const names = new Map(projects.map((p) => [p.id, p.name]));
    return tasks.filter((t) => this.d.org.get(t.id).deletedAt === null).map((t) => this.summary(t, names.get(t.projectId) ?? '', open))
      .sort((a, b) => (a.lastActivityAt < b.lastActivityAt ? 1 : -1));
  }

  private summary(t: Task, projectName: string, open: readonly AnyDecisionRequest[]): TaskSummary {
    let last = t.state.since;
    for (const r of t.runIds.slice(-1)) { const a = this.d.activity.lastAt(r); if (a && a > last) last = a; }
    const seen = this.d.seen.seenAt(t.id);
    const org = this.d.org.get(t.id);
    const adapter = this.d.adapters.get(t.agentId);
    return {
      id: t.id, title: t.title, projectId: t.projectId, projectName, agentId: t.agentId,
      agentName: adapter?.displayName ?? t.agentId, agentMark: adapter?.mark ?? 'generic',
      status: t.state.status, group: GROUP_OF[t.state.status], lastActivityAt: last,
      runningSince: t.state.status === 'running' ? t.state.since : null,
      unread: org.markedUnread || (seen === null ? t.createdAt < last : seen < last),
      needsYou: open.some((d) => d.taskId === t.id),
      createdAt: t.createdAt, pinned: org.pinned, snoozedUntil: org.snoozedUntil, settledAt: org.settledAt,
    };
  }

  get(taskId: TaskId): TaskDetail | null {
    const data = this.d.uow.transaction((tx) => {
      const task = tx.tasks.get(taskId);
      if (!task) return null;
      const project = tx.projects.get(task.projectId);
      const runs = task.runIds.map((id) => tx.runs.get(id)).filter((r): r is Run => r !== null);
      const decisions = tx.decisions.listOpen().filter((d) => d.taskId === taskId);
      const wsId = 'workspaceId' in task.state && task.state.workspaceId ? task.state.workspaceId : runs.at(-1)?.workspaceId ?? null;
      const ws = wsId ? tx.workspaces.get(wsId) : null;
      // The latest turn that changed files (a later turn with no changes keeps showing it).
      const csId = (task.state.status === 'review' ? task.state.changeSetId : undefined)
        ?? [...runs].reverse().map((r) => (r.state.status === 'succeeded' && r.state.result.kind === 'changes' ? r.state.result.changeSetId : null)).find((x) => x) ?? null;
      const changeSet = csId ? tx.changeSets.get(csId) : null;
      return { task, project, runs, decisions, ws, changeSet, open: tx.decisions.listOpen() };
    });
    if (!data || !data.project) return null;
    const { task, project, runs, decisions, ws, changeSet } = data;
    const liveRunId = [...runs].reverse().find((r) => this.d.orchestrator.isLive(r.id))?.id ?? null;
    const preparing = runs.some((r) => r.state.status === 'preparing');
    const released = !ws || ws.state.status === 'released' || ws.state.status === 'releasing';
    const checkpoints: CheckpointTurnView[] = this.d.checkpoints.listTurns(taskId).map((t) => ({
      turnId: t.turnId, runId: t.runId, createdAt: t.createdAt, files: t.files,
    }));
    return {
      summary: this.summary(task, project.name, data.open),
      task,
      runs: runs.map((r) => ({
        id: r.id, sequence: r.sequence, purpose: r.purpose, status: r.state.status, since: r.state.since,
        usage: 'usage' in r.state ? r.state.usage : null, authMode: r.startedWith.authMode, apiKeySource: r.startedWith.apiKeySource,
        failure: r.state.status === 'failed' ? r.state.failure.kind : null, failureDetail: r.state.status === 'failed' ? failureDetailOf(r.state.failure) : null,
        ran: { agentId: r.agentId, agentName: this.d.adapters.get(r.agentId)?.displayName ?? r.agentId, agentMark: this.d.adapters.get(r.agentId)?.mark ?? 'generic', model: r.startedWith.model ?? null },
      })),
      decisions,
      workspace: ws ? { path: ws.path, branch: ws.branch, baseBranch: ws.baseBranch, released } : null,
      changeSet,
      liveRunId,
      controls: controlsFor(task.state, { liveRunId, hasWorkspace: !released, preparing }),
      models: this.d.adapters.get(task.agentId)?.models,
      gitBranch: null, // filled async via getAsync for the header; sync get stays cheap
      checkpoints,
    };
  }

  /** Like get, but resolves the current git branch when the project has git. */
  async getAsync(taskId: TaskId): Promise<TaskDetail | null> {
    const d = this.get(taskId);
    if (!d) return null;
    const project = this.d.uow.transaction((tx) => tx.projects.get(d.task.projectId));
    if (!project?.hasGit) return d;
    const branch = this.d.currentBranch ? await this.d.currentBranch(project.repoRoot) : null;
    return { ...d, gitBranch: branch };
  }

  /** The live view's history: every run of the task, oldest first. `afterSeq` per run lets the view top up. */
  activity(taskId: TaskId, after: Readonly<Record<string, number>> = {}): ActivityEntry[] {
    const task = this.d.uow.transaction((tx) => tx.tasks.get(taskId));
    if (!task) return [];
    return task.runIds.flatMap((r) => this.d.activity.read(r, after[r] ?? 0));
  }

  async fileDiff(taskId: TaskId, filePath: string): Promise<string> {
    const d = this.get(taskId);
    if (!d) return '';
    const project = this.d.uow.transaction((tx) => tx.projects.get(d.task.projectId));
    if (!project) return '';
    // Prefer the latest turn that touched this file.
    for (const turn of [...d.checkpoints].reverse()) {
      const hit = turn.files.some((f) => f.path === filePath || f.to === filePath || f.from === filePath);
      if (!hit) continue;
      return this.d.checkpoints.fileDiff(taskId, turn.turnId, project.repoRoot, filePath) ?? '';
    }
    return '';
  }

  /** Checkpoint turn diff for a specific turn (timeline restore UI). */
  turnDiff(taskId: TaskId, turnId: string, filePath: string): string {
    const project = this.d.uow.transaction((tx) => {
      const t = tx.tasks.get(taskId);
      return t ? tx.projects.get(t.projectId) : null;
    });
    if (!project) return '';
    return this.d.checkpoints.fileDiff(taskId, turnId, project.repoRoot, filePath) ?? '';
  }

  listCheckpoints(taskId: TaskId): CheckpointTurnView[] {
    return this.d.checkpoints.listTurns(taskId).map((t) => ({
      turnId: t.turnId, runId: t.runId, createdAt: t.createdAt, files: t.files,
    }));
  }

  /** The latest turn with file changes, each with +/− lines from the checkpoint diff; null when there is none. */
  turnChanges(taskId: TaskId): TurnChangesView | null {
    const project = this.projectOf(taskId);
    if (!project) return null;
    const turn = [...this.d.checkpoints.listTurns(taskId)].reverse().find((t) => t.files.length > 0);
    if (!turn) return null;
    const files = turn.files.map((f) => {
      const p = f.to ?? f.path;
      const diff = f.kind === 'not-checkpointed' ? null : this.d.checkpoints.fileDiff(taskId, turn.turnId, project.repoRoot, p);
      let add = 0; let del = 0;
      for (const l of (diff ?? '').split('\n')) {
        if (l.startsWith('+++') || l.startsWith('---')) continue;
        if (l.startsWith('+')) add++; else if (l.startsWith('-')) del++;
      }
      return { path: p, kind: f.kind, add, del };
    });
    return { turnId: turn.turnId, files };
  }

  /** Per-file "Undo": restores one file from this turn's checkpoint (and later turns' originals of it). */
  async undoFile(taskId: TaskId, turnId: string, filePath: string): Promise<{ ok: true; restored: number; skipped: string[] } | { ok: false; error: string }> {
    const project = this.projectOf(taskId);
    if (!project) return { ok: false, error: 'not found' };
    if (!this.d.checkpoints.getTurn(taskId, turnId)) return { ok: false, error: 'turn not found' };
    const r = await this.d.checkpoints.restoreFile(taskId, turnId, project.repoRoot, filePath);
    return { ok: true, restored: r.restored, skipped: r.skipped };
  }

  private projectOf(taskId: TaskId) {
    return this.d.uow.transaction((tx) => {
      const t = tx.tasks.get(taskId);
      return t ? tx.projects.get(t.projectId) : null;
    });
  }

  async restoreTurn(taskId: TaskId, turnId: string): Promise<{ ok: true; restored: number; skipped: string[] } | { ok: false; error: string }> {
    const project = this.d.uow.transaction((tx) => {
      const t = tx.tasks.get(taskId);
      return t ? tx.projects.get(t.projectId) : null;
    });
    if (!project) return { ok: false, error: 'not found' };
    if (!this.d.checkpoints.getTurn(taskId, turnId)) return { ok: false, error: 'turn not found' };
    const r = await this.d.checkpoints.restoreFrom(taskId, turnId, project.repoRoot);
    return { ok: true, restored: r.restored, skipped: r.skipped };
  }

  /** @deprecated Snapshot commits are gone; always null. */
  async snapshotCommit(_taskId: TaskId) {
    return null;
  }

  markSeen(taskId: TaskId): void {
    this.d.seen.markSeen(taskId, this.d.clock.now());
    if (this.d.org.get(taskId).markedUnread) this.d.org.update(taskId, { markedUnread: false });
  }

  /** The chat's model; the next turn uses it (a running turn keeps the one it started with). */
  async setModel(taskId: TaskId, model: string | null): Promise<boolean> {
    if (this.d.rustTasks) return this.saved(await this.d.rustTasks.setModel(taskId, model));
    return this.d.uow.write((tx) => {
      const t = tx.tasks.get(taskId);
      if (!t) return false;
      // The menu comes from the agent's SDK at runtime, so any id it offered is accepted (verbatim to the SDK).
      // A new model drops the effort: levels differ per model and the menu offers the new model's own.
      const rev = tx.tasks.revisionOf(taskId);
      if (!tx.tasks.put({ ...t, model, effort: t.model === model ? t.effort ?? null : null, revision: (rev ?? 0) + 1 }, rev).ok) return false;
      tx.appendEvent({ type: 'task.renamed', taskId }); // same "chat details changed" signal the views already reload on
      return true;
    });
  }

  /**
   * The composer's model menu lists every agent's models: picks `model` (null = Auto) on `agentId` for the next turn.
   * Same agent as the session in use: like setModel, the session continues. Another agent: the next follow-up starts a
   * fresh session there, seeded with the failover handoff. Refused while a turn runs or waits (no switching mid-run).
   */
  async setAgentModel(taskId: TaskId, agentId: AgentId, model: string | null): Promise<boolean> {
    if (!this.d.adapters.get(agentId)) return false;
    return this.d.uow.write((tx) => {
      const t = tx.tasks.get(taskId);
      if (!t || !canSwitchModel(t.state.status)) return false;
      const lastRun = t.runIds.length > 0 ? tx.runs.get(t.runIds[t.runIds.length - 1]!) : null;
      const current = lastRun?.agentId ?? t.agentId;
      const sameAgent = agentId === current;
      const agentSwitch = sameAgent || t.runIds.length === 0 ? undefined : { from: current };
      const rev = tx.tasks.revisionOf(taskId);
      const next: Task = { ...t, agentId, model, effort: sameAgent && t.model === model ? t.effort ?? null : null, agentSwitch, revision: (rev ?? 0) + 1 };
      if (!tx.tasks.put(next, rev).ok) return false;
      tx.appendEvent({ type: 'task.renamed', taskId });
      return true;
    });
  }

  /** The chat's reasoning effort for its model; the next turn uses it. */
  async setEffort(taskId: TaskId, effort: string | null): Promise<boolean> {
    if (this.d.rustTasks) return this.saved(await this.d.rustTasks.setEffort(taskId, effort));
    return this.d.uow.write((tx) => {
      const t = tx.tasks.get(taskId);
      if (!t) return false;
      const rev = tx.tasks.revisionOf(taskId);
      if (!tx.tasks.put({ ...t, effort, revision: (rev ?? 0) + 1 }, rev).ok) return false;
      tx.appendEvent({ type: 'task.renamed', taskId });
      return true;
    });
  }

  async rename(taskId: TaskId, title: string): Promise<boolean> {
    const name = title.trim();
    if (!name || name.length > 200) return false;
    return this.d.uow.write((tx) => {
      const t = tx.tasks.get(taskId);
      if (!t) return false;
      const rev = tx.tasks.revisionOf(taskId);
      if (!tx.tasks.put({ ...t, title: name, revision: (rev ?? 0) + 1 }, rev).ok) return false;
      tx.appendEvent({ type: 'task.renamed', taskId });
      return true;
    });
  }

  /** Removes a task from every list once nothing is left to do or keep (done, cancelled, draft). Nothing is erased. */
  /**
   * Deletes a chat. A running or waiting chat is stopped first (cancel: the agent process ends, nothing is reverted).
   * Then Labeo's own records go (task, runs with their session ids, decisions, explanations, the workspace record) and
   * Labeo's own files (`runs/<runId>/`: activity and transcript; `checkpoints/<taskId>/`). The project folder is never
   * touched: Labeo releases its workspace record only, and file removal is confined to Labeo's data folders.
   */
  async remove(taskId: TaskId): Promise<boolean> {
    const t = this.d.uow.transaction((tx) => tx.tasks.get(taskId));
    if (!t) return false;
    const s = t.state.status;
    if (s !== 'cancelled' && s !== 'done') {
      const d = this.get(taskId);
      if (d?.controls.cancel && !(await this.cancel(taskId))) return false;
      if (d?.liveRunId && this.d.orchestrator.isLive(d.liveRunId)) return false; // still stopping: keep everything
    }
    const runIds = [...t.runIds];
    const gone = this.d.rustTasks
      ? await this.d.rustTasks.remove(taskId)
      : await this.d.uow.write((tx) => {
        const task = tx.tasks.get(taskId);
        if (!task) return false;
        const workspaceIds = new Set<string>();
        for (const id of task.runIds) { const r = tx.runs.get(id); if (r) workspaceIds.add(r.workspaceId); tx.runs.remove(id); }
        if ('workspaceId' in task.state && task.state.workspaceId) workspaceIds.add(task.state.workspaceId);
        for (const w of workspaceIds) tx.workspaces.remove(w as never);
        for (const x of tx.decisions.listByTask(taskId)) tx.decisions.remove(x.id);
        for (const x of tx.explanations.listByTask(taskId)) tx.explanations.remove(x.runId);
        tx.tasks.remove(taskId);
        tx.appendEvent({ type: 'task.deleted', taskId });
        return true;
      });
    if (!gone) return false;
    for (const r of runIds) { try { this.d.activity.removeRun(r); } catch { /* best effort: the records are gone */ } }
    try { this.d.checkpoints.removeTask(taskId); } catch { /* best effort */ }
    this.d.org.update(taskId, { deletedAt: this.d.clock.now(), pinned: false }); // hides it even if a stale view lists it
    return true;
  }

  async create(req: NewTaskRequest): Promise<Result<TaskId, { readonly kind: 'project-not-found' | 'agent-not-found' | 'empty' }>> {
    if (this.d.rustTasks) return this.createInRust(req);
    if (!req.instruction.trim()) return { ok: false, error: { kind: 'empty' } };
    if (!this.d.adapters.get(req.agentId)) return { ok: false, error: { kind: 'agent-not-found' } };
    // No Labeo folder grants: each agent's own permission checks decide what it may touch outside the project folder.
    const id = this.d.ids.next<TaskId>();
    const at = this.d.clock.now();
    const r = await this.d.uow.write((tx): Result<TaskId, { kind: 'project-not-found' }> => {
      const project = tx.projects.get(req.projectId);
      if (!project) return { ok: false, error: { kind: 'project-not-found' } };
      const task: Task = {
        id, projectId: project.id, title: req.title.trim() || req.instruction.trim().split('\n')[0]!.slice(0, 80), instruction: req.instruction.trim(),
        agentId: req.agentId, model: req.model ?? null, effort: req.effort ?? null, origin: { kind: 'user' }, baseBranch: project.defaultBaseBranch, extraRuleSetIds: [...req.ruleSetIds],
        retryPolicy: DEFAULT_RETRY, priority: 'normal', createdAt: at, runIds: [], revision: 1,
        state: req.start ? { status: 'queued', since: at, next: { kind: 'first' }, notBefore: null } : { status: 'draft', since: at },
      };
      tx.tasks.put(task, null);
      tx.appendEvent({ type: 'task.created', taskId: id, projectId: project.id });
      return { ok: true, value: id };
    });
    if (r.ok) {
      if (req.attachments?.length) this.d.attachments?.assign(id, req.attachments);
      this.d.onCreated?.(id);
      this.d.seen.markSeen(id, at); this.d.kick();
    }
    return r;
  }

  private saved(kind: RustSave): boolean {
    if (kind === 'rejected') return false;
    rustWrote(kind, this.d.onSaveError);
    return true;
  }

  private async createInRust(req: NewTaskRequest): Promise<Result<TaskId, { readonly kind: 'project-not-found' | 'agent-not-found' | 'empty' }>> {
    const r = await this.d.rustTasks!.create(req);
    if (r.kind === 'rejected') return { ok: false, error: { kind: r.error } };
    if (r.kind === 'failed') { rustWrote('failed', this.d.onSaveError); throw new Error('rust save failed'); }
    const id = r.id as TaskId;
    if (req.attachments?.length) this.d.attachments?.assign(id, req.attachments);
    this.d.onCreated?.(id);
    this.d.seen.markSeen(id, this.d.clock.now());
    this.d.kick();
    return { ok: true, value: id };
  }

  private require(taskId: TaskId, control: ControlName): TaskDetail | null {
    const d = this.get(taskId);
    return d && d.controls[control] ? d : null;
  }

  async start(taskId: TaskId): Promise<boolean> {
    if (!this.require(taskId, 'start')) return false;
    await this.d.uow.write((tx) => applyTask(tx, taskId, { type: 'start-draft' }, this.d.clock.now()));
    this.d.kick();
    return true;
  }

  async stop(taskId: TaskId): Promise<boolean> {
    const d = this.require(taskId, 'stop');
    if (!d) return false;
    // Before the process is up the run is still preparing: stop that run, so the button works as soon as it shows.
    const runId = d.liveRunId ?? [...d.runs].reverse().find((r) => r.status === 'preparing')?.id ?? null;
    return runId ? this.d.orchestrator.stop(runId) : false;
  }

  async cancel(taskId: TaskId): Promise<boolean> {
    const d = this.require(taskId, 'cancel');
    if (!d) return false;
    if (d.liveRunId) {
      // The orchestrator cancels the task when the run ends; then the task folder is released.
      await this.d.orchestrator.cancel(d.liveRunId);
      for (let i = 0; i < 100 && this.d.orchestrator.isLive(d.liveRunId); i++) await new Promise((r) => setTimeout(r, 100));
    } else if (this.d.rustTasks) {
      if (!await this.d.rustTasks.cancelIdle(taskId)) return false;
    } else {
      const status = await this.d.uow.write((tx) => {
        const t = tx.tasks.get(taskId);
        if (!t || t.state.status === 'cancelled') return t?.state.status;
        for (const x of tx.decisions.listOpen().filter((x) => x.taskId === taskId)) {
          tx.decisions.put({ ...x, status: { state: 'void', reason: 'task-cancelled', at: this.d.clock.now() } } as AnyDecisionRequest, tx.decisions.revisionOf(x.id));
          tx.appendEvent({ type: 'decision.closed', decisionId: x.id, taskId });
        }
        return applyTask(tx, taskId, { type: 'cancel' }, this.d.clock.now()).state.status;
      });
      if (status !== 'cancelled') return false;
    }
    await this.d.release(taskId);
    return true;
  }

  async retry(taskId: TaskId): Promise<boolean> {
    if (!this.require(taskId, 'retry')) return false;
    await this.d.uow.write((tx) => applyTask(tx, taskId, { type: 'retry-manually' }, this.d.clock.now()));
    this.d.kick();
    return true;
  }

  async followUp(taskId: TaskId, message: string, attachments: readonly string[] = []): Promise<boolean> {
    const trimmed = message.trim();
    if (!trimmed || !this.require(taskId, 'followUp')) return false;
    const ok = this.d.rustTasks ? await this.followUpInRust(taskId, trimmed) : (await this.d.review.requestChanges(taskId, trimmed)).ok;
    if (ok && attachments.length > 0) this.d.attachments?.assign(taskId, attachments);
    if (ok) this.d.kick();
    return ok;
  }

  private async followUpInRust(taskId: TaskId, message: string): Promise<boolean> {
    const plan = this.d.review.plan(taskId);
    if (!plan.ok || !this.d.rustTasks) return false;
    return this.d.rustTasks.transition(taskId, { type: 'request-changes', message, resumeSession: plan.value.resumeSession, workspaceId: plan.value.workspaceId });
  }

  /** The task folder to open, when the control is on. */
  folderOf(taskId: TaskId): string | null { const d = this.require(taskId, 'openFolder'); return d?.workspace?.path ?? null; }

  /**
   * Answers a decision with the same routing as the inbox: live approvals and blocked Labeo MCP calls go to the
   * waiting process, a question left at the end of a turn queues the resumed run, and system decisions (recovery)
   * move the task as the statechart says.
   */
  async answer(decisionId: DecisionId, answer: DecisionAnswer): Promise<boolean> {
    const decision = this.d.uow.transaction((tx) => tx.decisions.get(decisionId));
    // Idempotent: a second answer (double click, toast after the card) is ignored, not reported as an error.
    if (decision?.status.state === 'answered') return true;
    if (!decision || decision.status.state !== 'open') return false;
    let ok = false;
    if (decision.origin.kind !== 'system') ok = await this.d.orchestrator.answer(decisionId, answer);
    else if (decision.prompt.kind === 'recovery') ok = await this.answerRecovery(decision, answer);
    if (ok) this.d.kick();
    return ok;
  }

  private async answerRecovery(decision: AnyDecisionRequest, answer: DecisionAnswer): Promise<boolean> {
    if (decision.prompt.kind !== 'recovery' || answer.kind !== 'recovery') return false;
    if (this.d.rustRunStart) return rustAnswered(await this.d.rustRunStart.answerRecovery(decision.id, answer), this.d.onSaveError);
    const prompt = decision.prompt;
    const { uow, clock } = this.d;
    return uow.write((tx) => {
      const task = tx.tasks.get(decision.taskId);
      if (task?.state.status !== 'needs-decision') return false;
      const run = tx.runs.get(prompt.interruptedRunId);
      const session = run && run.state.status === 'interrupted' ? run.state.sessionRef : null;
      const workspaceId = task.state.workspaceId;
      if (answer.action === 'resume-session' && (!prompt.canResumeSession || !session || !workspaceId)) return false;
      if (answer.action === 'restart-fresh' && !workspaceId) return false;
      tx.decisions.put({ ...decision, status: { state: 'answered', answer, answeredAt: clock.now() } } as AnyDecisionRequest, tx.decisions.revisionOf(decision.id));
      tx.appendEvent({ type: 'decision.closed', decisionId: decision.id, taskId: decision.taskId });
      if (answer.action === 'cancel-task') { applyTask(tx, decision.taskId, { type: 'cancel' }, clock.now()); return true; }
      const next = { kind: 'recover' as const, workspaceId: workspaceId!, interruptedRunId: prompt.interruptedRunId, resumeSession: answer.action === 'resume-session' ? session : null };
      applyTask(tx, decision.taskId, { type: 'decision-answered', decisionId: decision.id, then: { kind: 'queue', next } }, clock.now());
      return true;
    });
  }
}

/** The original error text behind a failure, for the Runs list: the agent's message, or why Labeo blocked the start. */
function failureDetailOf(f: import('../../core/types/task').Failure): string | null {
  if (f.kind === 'auth-required') return f.detail ?? null;
  if ('message' in f && typeof f.message === 'string') return f.message || null;
  return null;
}

/** The model (and agent) can change only between turns: never while a turn is queued, running or waiting on a decision. */
export function canSwitchModel(status: Task['state']['status']): boolean {
  return status !== 'queued' && status !== 'running' && status !== 'needs-decision';
}
