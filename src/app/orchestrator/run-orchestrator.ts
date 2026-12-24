import type { AdapterHost, AgentAdapter, AgentEvent, AgentRunReport, AgentSession, ModelOption, RunSpec, Usage } from '../../core/types/adapter';
import type { AnyDecisionRequest, DecisionAnswer } from '../../core/types/decision';
import type { ActivityEntry, DomainEvent } from '../../core/types/events';
import type { ChangeSet, FileChange } from '../../core/types/changeset';
import type { Clock, IdFactory, LabeoMcpGateway, Repositories, RuleProvider, WorkspaceManager } from '../../core/types/ports';
import type { CheckpointStore } from '../../core/types/checkpoint';
import type { LabeoMcpEndpoint, LabeoMcpToolName } from '../../core/types/mcp';
import type {
  AbsolutePath, AgentDecisionToken, ChangeSetId, DecisionId, IsoTimestamp, McpCallId, NonEmptyArray, OneLine, RunId, SecretRef, TaskId,
} from '../../core/types/primitives';
import type { AgentAvailability } from '../../core/types/agent';
import type { ApiKeySource } from '../../core/types/signin';
import type { Failure, NextRun, Run, RunEvent, RunResult, RunState, Task, TaskEvent, TaskState } from '../../core/types/task';
import type { Workspace } from '../../core/types/workspace';
import type { RunAttachment, SavedAttachment } from '../../core/types/attachment';
import type { UsageRunInput } from '../../core/types/usage';
import { reduceRun } from '../../core/lifecycle/run-reducer';
import { reduceTask } from '../../core/lifecycle/task-reducer';
import { guardSession } from '../../core/lifecycle/session-guard';
import type { AgentId, AgentSessionRef } from '../../core/types/primitives';
import { classify, countFileRefs, type ClassifierSource, type Tier } from '../routing/classifier';
import {
  decideNext, ESCALATE_MESSAGE, failoverReasonOf, failoverSeed, implementMessage, isFailoverOutcome,
  planInstruction, planTurn, reportsTestFailure, type TurnPlan, type TurnState,
} from '../routing/routing';

export type Tx = Repositories & { appendEvent(e: DomainEvent): void };
export interface Uow {
  transaction<T>(fn: (tx: Tx) => T): T;
  write<T>(fn: (tx: Tx) => T): Promise<T>;
}

/** The host a run gets: an AdapterHost plus what the orchestrator needs to supervise processes. */
export interface RunHostHandle extends AdapterHost {
  /** Resolves when every process the adapter started has exited; carries the first one's exit code. */
  exited(): Promise<{ readonly exitCode: number | null }>;
  killAll(): Promise<void>;
}
export interface RunHostFactory {
  create(req: { readonly runId: RunId; readonly secrets: readonly SecretRef[] }): Promise<RunHostHandle>;
}

/** The auth mode the user picked for an agent. The key is stored by Labeo; the subscription login is the CLI's own. */
export type AgentAuthChoice =
  | { readonly mode: 'api-key'; readonly secret: SecretRef; readonly source: ApiKeySource }
  | { readonly mode: 'subscription-login' };

/** Points where tests (and later the UI) can observe or pause a run. */
export type RunPoint = 'before-spawn' | 'running' | 'awaiting-input' | 'collecting' | 'finished';

export interface OrchestratorDeps {
  readonly uow: Uow;
  readonly workspaces: WorkspaceManager;
  readonly adapters: { get(id: Task['agentId']): AgentAdapter | null };
  readonly hosts: RunHostFactory;
  readonly rules: RuleProvider;
  readonly clock: Clock;
  readonly ids: IdFactory;
  readonly transcriptFile: (runId: RunId) => string;
  /**
   * How the user chose to authenticate an agent (settings, M6): the stored API key, or the agent's own CLI login.
   * Null = nothing configured: the start is blocked with `auth-required`.
   */
  readonly credentials: { authFor(agentId: Task['agentId']): AgentAuthChoice | { readonly mode: 'expired' } | null };
  /** Build flag (docs/07, docs/09): `pending-legal-review` auth modes may be used only when this is on. */
  readonly allowPendingAuthModes: boolean;
  /** The chat's "Allow for this chat" commands (passed to Claude Code as its own allow rules). */
  readonly approvals?: {
    commands(taskId: TaskId): readonly string[];
    allowCommand(taskId: TaskId, command: string): boolean;
  };
  readonly hooks?: { reached?(point: RunPoint, runId: RunId): Promise<void> | void };
  /**
   * The Labeo MCP server (M5): the gateway opens a per-run endpoint for agents with `labeoMcp = yes`; `resolve`
   * delivers an answer to a blocked `labeo_request_decision` (app/labeo-mcp). Absent = no Labeo MCP.
   */
  readonly labeoMcp?: { readonly gateway: LabeoMcpGateway; resolve(callId: McpCallId, answer: Extract<DecisionAnswer, { kind: 'question' | 'choice' }>): boolean };
  /** The live view (M6): one line per agent message, tool call, file change, progress report, decision and status. */
  readonly live?: { publish(e: ActivityInput): void | Promise<void> };
  /** Per-turn file checkpoints (safety net replacing git snapshots). */
  readonly checkpoints?: CheckpointStore;
  /** Active turn id per task (shared with the workspace manager's snapshot). */
  readonly turns?: { get(taskId: string): string | undefined; set(taskId: string, turnId: string): void; delete(taskId: string): void };
  /** Chat attachments: the files sent with the message that queued this run, moved into `runs/<runId>/attachments/`. */
  readonly attachments?: { commit(taskId: TaskId, runId: RunId): { readonly saved: readonly SavedAttachment[]; readonly forAgent: readonly RunAttachment[] } };
  /** Usage log (Settings → Agents usage overview): counts and ids of each finished run. A failure never affects the run. */
  readonly usageLog?: { record(input: UsageRunInput): void };
  /**
   * Automatic routing (app/routing): classify each user turn, pick the model within the run's agent, escalate once, fail
   * over to the other connected agent on usage limit / auth error / crash. Absent = every run uses the chat's model.
   */
  readonly routing?: {
    /** Every agent Labeo knows, in display order (failover picks the first other one that is connected). */
    readonly agentIds: readonly AgentId[];
    /** A short summary of the chat so far, for a failover session's first message. Never logged. */
    summary?(taskId: TaskId): string;
    /** Files the chat's runs changed so far (paths only), for a handoff seed. */
    changedFiles?(taskId: TaskId): readonly string[];
    /** Files open in the project's views (a classifier signal). */
    openFiles?(taskId: TaskId): number;
    /** Classifier timeout; default 3 s. */
    readonly classifyTimeoutMs?: number;
  };
  /**
   * Tauri: the writes before the agent process starts. Absent: this process saves them (tests and scripts).
   * A false result is a failed run; this process does not write it instead.
   */
  readonly rustRunStart?: RustRunStart;
  readonly onSaveError?: (message: string, error: unknown) => void;
  /** User setting: skip Claude Code command/edit confirmation. Read at each session start. */
  readonly autoApprovePermissions?: () => boolean;
}

/** Saved, the rule refused it, or the database write failed. A failure is not written here instead. */
export type RustSave = 'saved' | 'rejected' | 'failed';

export function rustWrote(kind: RustSave, log?: (message: string, error: unknown) => void): void {
  if (kind === 'saved') return;
  const error = new Error('rust save failed');
  if (kind === 'failed') (log ?? ((message, e) => console.error(message, e)))('rust save failed', error);
  throw error;
}

/** A refused answer stays false. A database failure is logged and thrown, so the caller can tell it from a refusal. */
export function rustAnswered(kind: RustSave, log?: (message: string, error: unknown) => void): boolean {
  if (kind === 'rejected') return false;
  rustWrote(kind, log);
  return true;
}

/** Saves Rust applies with the run and task rules. A failure is not written here instead. */
export interface RustRunStart {
  saveWorkspace(workspace: Workspace): Promise<boolean>;
  startBlocked(taskId: TaskId, failure: Failure): Promise<boolean>;
  begin(run: Run): Promise<boolean>;
  prepareFailed(taskId: TaskId, runId: RunId, failure: Failure): Promise<boolean>;
  spawned(runId: RunId): Promise<boolean>;
  sessionRef(runId: RunId, sessionRef: string): Promise<boolean>;
  openDecision(decision: AnyDecisionRequest): Promise<boolean>;
  sessionEnded(runId: RunId): Promise<boolean>;
  stopWaiting(runId: RunId): Promise<RustSave>;
  setAgent(runId: RunId, agentId: AgentId, model: string | null, failedOverFrom?: Run['failedOverFrom']): Promise<boolean>;
  finished(runId: RunId, report: AgentRunReport): Promise<RustSave>;
  runFailed(taskId: TaskId, runId: RunId, attempt: number, failure: Failure): Promise<RustSave>;
  cancelTask(taskId: TaskId): Promise<RustSave>;
  collectFailed(runId: RunId, taskId: TaskId, runFailure: Failure, taskFailure: Failure): Promise<RustSave>;
  collected(input: { runId: RunId; taskId: TaskId; workspaceId: Workspace['id']; headSha: string; usage: Usage | null; result: RunResult; changeSet: ChangeSet | null }): Promise<RustSave>;
  answerLive(decisionId: DecisionId, answer: DecisionAnswer): Promise<RustSave>;
  answerTurnEnded(decisionId: DecisionId, answer: DecisionAnswer): Promise<RustSave>;
  answerRecovery(decisionId: DecisionId, answer: DecisionAnswer): Promise<RustSave>;
  mcpPending(decisionId: DecisionId, runId: RunId, taskId: TaskId): Promise<boolean>;
  chatUpdated(chatId: string): Promise<RustSave>;
  releaseWorkspace(workspaceId: Workspace['id']): Promise<RustSave>;
}

/** One agent prepared to run a session in this run: its adapter, host (with its own secrets), rules and auth. */
interface AgentSlot {
  readonly agentId: AgentId;
  readonly adapter: AgentAdapter;
  readonly host: RunHostHandle;
  readonly rules: ReturnType<AgentAdapter['materializeRules']>;
  readonly authMode: 'api-key' | 'subscription-login';
  readonly executable: AbsolutePath;
  readonly secretEnv: readonly { readonly envVar: string; readonly secret: SecretRef }[];
  readonly labeoMcp: LabeoMcpEndpoint | null;
}
interface RoutingStep { readonly kind: 'plan' | 'implement'; readonly tier: Tier; readonly escalated: boolean; readonly failover: boolean }
interface TurnRoute { readonly tier: Tier; readonly source: ClassifierSource; readonly plan: TurnPlan; readonly classifierMs?: number }
/** An agent that passed the readiness check: what a tool-less call needs (no secret values, only references). */
export interface ReadyAgent {
  readonly adapter: AgentAdapter;
  readonly executable: AbsolutePath | undefined;
  readonly authMode: 'api-key' | 'subscription-login';
  readonly secretEnv: readonly { readonly envVar: string; readonly secret: SecretRef }[];
}

/** The same run mode with its text rewritten (fresh instruction or resume message). */
function withText(mode: RunSpec['mode'], f: (text: string) => string): RunSpec['mode'] {
  return mode.kind === 'fresh' ? { kind: 'fresh', instruction: f(mode.instruction) } : { kind: 'resume', sessionRef: mode.sessionRef, message: f(mode.message) };
}

/** What a publisher sends; the activity log adds `seq` and `at`. */
export type ActivityInput = Omit<ActivityEntry, 'seq' | 'at'>;

/** The Labeo MCP tools a run gets (subtask tools stay off until 08 Phase 7). Skill history and restore read the vault on disk. */
export const LABEO_RUN_TOOLS: NonEmptyArray<LabeoMcpToolName> = ['labeo_get_rules', 'labeo_get_skill', 'labeo_report_progress', 'labeo_request_decision', 'labeo_skill_history', 'labeo_restore_skill', 'labeo_run_in_terminal'];

/** Loads, reduces and saves an entity with its transition event in one transaction. */
export function applyTask(tx: Tx, taskId: TaskId, event: TaskEvent, at: IsoTimestamp): Task {
  const task = tx.tasks.get(taskId);
  if (!task) throw new Error(`task ${taskId} not found`);
  const r = reduceTask(task.state as never, event, at) as { ok: true; value: TaskState } | { ok: false; error: { message: string } };
  if (!r.ok) throw new Error(r.error.message);
  const rev = tx.tasks.revisionOf(taskId);
  const next: Task = { ...task, state: r.value, revision: (rev ?? 0) + 1 };
  const put = tx.tasks.put(next, rev);
  if (!put.ok) throw new Error(`task ${taskId} changed concurrently`);
  tx.appendEvent({ type: 'task.transitioned', taskId, from: task.state.status, to: r.value });
  return next;
}
export function applyRun(tx: Tx, runId: RunId, event: RunEvent, at: IsoTimestamp): Run {
  const run = tx.runs.get(runId);
  if (!run) throw new Error(`run ${runId} not found`);
  const r = reduceRun(run.state as never, event, at) as { ok: true; value: RunState } | { ok: false; error: { message: string } };
  if (!r.ok) throw new Error(r.error.message);
  const next: Run = { ...run, state: r.value };
  const rev = tx.runs.revisionOf(runId);
  if (!tx.runs.put(next, rev).ok) throw new Error(`run ${runId} changed concurrently`);
  tx.appendEvent({ type: 'run.transitioned', runId, taskId: run.taskId, from: run.state.status, to: r.value });
  return next;
}

interface Live { readonly session: AgentSession; readonly host: RunHostHandle; readonly tokens: Map<DecisionId, AgentDecisionToken>; readonly secrets: readonly SecretRef[] }

/** True when `list` is the adapter's built-in menu (no extra description or effort levels), not a live SDK list. */
function sameBuiltin(list: readonly ModelOption[], builtin: readonly ModelOption[]): boolean {
  if (list.length !== builtin.length) return false;
  return list.every((m, i) => {
    const b = builtin[i]!;
    return m.id === b.id && m.label === b.label && (m.description ?? '') === (b.description ?? '') && (m.efforts?.length ?? 0) === (b.efforts?.length ?? 0);
  });
}

/**
 * Drives one run end to end (docs/03): workspace → run record → supervised agent → events → collecting.
 * Headless: the scheduler (M6) decides when to call `run`, the UI calls `answer` and `cancel`.
 */
export class RunOrchestrator {
  private readonly live = new Map<RunId, Live>();
  private readonly stopping = new Set<RunId>();
  /** Live decisions whose answer is being delivered right now (makes answering idempotent). */
  private readonly answering = new Set<DecisionId>();
  constructor(private readonly d: OrchestratorDeps) {}

  /**
   * Session cache of each agent's live SDK model list. A failure (offline, timeout, empty or built-in alias list)
   * is returned for that call but not stored, so the next call tries the SDK again.
   */
  private readonly modelLists = new Map<Task['agentId'], Promise<readonly ModelOption[]>>();

  private builtinModels(agentId: Task['agentId']): readonly ModelOption[] {
    return this.d.adapters.get(agentId)?.models ?? [{ id: null, label: 'Default' }];
  }

  /** Executable for a model-list call when the run's auth gate is closed. Null when the CLI itself is not ready. */
  private async catalogueContext(agentId: Task['agentId'], host: AdapterHost): Promise<{ executable: AbsolutePath | undefined; auth: { mode: 'subscription-login' }; secretEnv: readonly [] } | null> {
    const adapter = this.d.adapters.get(agentId);
    if (!adapter) return null;
    try {
      const probe = await adapter.probe(host);
      if (probe.status !== 'ready') return null;
      return { executable: probe.executable as AbsolutePath | undefined, auth: { mode: 'subscription-login' }, secretEnv: [] };
    } catch {
      return null;
    }
  }

  /**
   * The models the agent's SDK offers now, with the same probe and auth a run would use. On any failure: the adapter's
   * small constant list, and a warning in the log (the reason's kind only; never a key, path or account detail).
   * That fallback is not cached — the next `listModels` (menu open, or connectivity back) asks the SDK again.
   */
  listModels(agentId: Task['agentId']): Promise<readonly ModelOption[]> {
    const cached = this.modelLists.get(agentId);
    if (cached) return cached;
    const adapter = this.d.adapters.get(agentId);
    const fallback = this.builtinModels(agentId);
    if (!adapter?.listModels) return Promise.resolve(fallback);
    let p!: Promise<readonly ModelOption[]>;
    p = (async () => {
      let probeHost: RunHostHandle | undefined;
      try {
        probeHost = await this.d.hosts.create({ runId: 'probe' as RunId, secrets: [] });
        // The shared readiness check (app-start warm-up), not a probe of its own.
        const ready = await this.warmUp(agentId);
        // The catalogue is on the CLI. `claude auth status` can say signed out while `supportedModels()` still
        // returns the versioned names, so a missing Labeo login must not hide them.
        const ctx = ready
          ? { executable: ready.executable, auth: { mode: ready.authMode }, secretEnv: ready.secretEnv }
          : await this.catalogueContext(agentId, probeHost);
        if (!ctx) throw new Error('agent not ready or not signed in');
        const readyP = this.readiness.get(agentId)?.p;
        const host = await this.d.hosts.create({ runId: 'models' as RunId, secrets: ctx.secretEnv.map((s) => s.secret) });
        const list = await adapter.listModels!(host, ctx);
        // An empty list, or the same unversioned aliases as the built-in menu, is a failed fetch — not a live result.
        if (list.length === 0 || sameBuiltin(list, fallback)) throw new Error('model list unavailable');
        if (this.readiness.get(agentId)?.p === readyP) this.modelCache.set(agentId, list);
        return list;
      } catch (e) {
        if (this.modelLists.get(agentId) === p) this.modelLists.delete(agentId);
        const why = e instanceof Error ? e.message.split('\n')[0]!.slice(0, 80) : 'error';
        probeHost?.log('adapter', `warning: ${agentId} model list unavailable (${why}); using the built-in list`);
        return fallback;
      }
    })();
    this.modelLists.set(agentId, p);
    return p;
  }

  /**
   * Readiness cache (session memory only): the agent's install/version/login check and auth choice, shared by every
   * caller. Keyed by the user's auth choice so a settings change re-checks; `invalidateAgent` drops it on a connection
   * change or a CLI-not-found / spawn error. Holds no secret: a SecretRef is a reference, never the key.
   */
  private readonly readiness = new Map<AgentId, { readonly key: string; readonly p: Promise<ReadyAgent | null> }>();
  /** Model lists fetched in the background by `warmUp`; routing reads this and never waits for it. */
  private readonly modelCache = new Map<AgentId, readonly ModelOption[]>();

  private authKey(agentId: AgentId): string {
    const c = this.d.credentials.authFor(agentId);
    return c === null ? 'none' : c.mode === 'api-key' ? `api-key:${String(c.secret)}:${c.source}` : c.mode;
  }

  /**
   * Checks the agent once (probe + auth, no prompt, no tokens) and caches the result; concurrent callers share one
   * check. When ready, the model list is fetched in the background into `modelCache`. Never throws.
   */
  warmUp(agentId: AgentId): Promise<ReadyAgent | null> {
    const key = this.authKey(agentId);
    const hit = this.readiness.get(agentId);
    if (hit && hit.key === key) return hit.p;
    const p = (async (): Promise<ReadyAgent | null> => {
      const adapter = this.d.adapters.get(agentId);
      if (!adapter) return null;
      const probe = await adapter.probe(await this.d.hosts.create({ runId: 'probe' as RunId, secrets: [] }));
      if (probe.status !== 'ready') return null;
      const auth = this.resolveAuth(adapter, probe, agentId);
      if (!auth.ok) return null;
      return { adapter, executable: probe.executable as AbsolutePath | undefined, authMode: auth.mode, secretEnv: auth.secretEnv };
    })().catch(() => null);
    this.readiness.set(agentId, { key, p });
    void p.then((r) => {
      if (!r || this.modelCache.has(agentId)) return;
      void this.listModels(agentId).then((l) => {
        if (this.readiness.get(agentId)?.p !== p) return;
        const builtin = this.builtinModels(agentId);
        // The built-in alias list is a stand-in for a failed fetch, not a list routing should keep.
        if (l === builtin || sameBuiltin(l, builtin)) return;
        this.modelCache.set(agentId, l);
      }).catch(() => {});
    });
    return p;
  }

  /** Connection state changed (sign in/out, key or mode change) or the CLI went missing: check again next time. */
  invalidateAgent(agentId: AgentId): void {
    this.readiness.delete(agentId);
    this.modelCache.delete(agentId);
    this.modelLists.delete(agentId);
  }

  /** The cached model list, or null (and a background warm-up) when it isn't there yet. Never waits. */
  cachedModels(agentId: AgentId): readonly ModelOption[] | null {
    const l = this.modelCache.get(agentId);
    if (l) return l;
    void this.warmUp(agentId);
    return null;
  }

  /**
   * One short, tool-less model call through the agent's adapter (Labeo chat routing, tier classifier), using the
   * cached readiness check. `timeoutMs` bounds the model call only, not the check. Null when the agent has no `ask`, is
   * not ready or not signed in, times out, or the call fails (logged by kind only). A CLI-not-found / spawn error drops
   * the cache so the next call checks again.
   */
  async ask(agentId: Task['agentId'], prompt: string, timeoutMs?: number): Promise<string | null> {
    const ready = await this.warmUp(agentId);
    if (!ready?.adapter.ask) return null;
    const host = await this.d.hosts.create({ runId: 'ask' as RunId, secrets: ready.secretEnv.map((s) => s.secret) });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const call = ready.adapter.ask(host, { executable: ready.executable, auth: { mode: ready.authMode }, secretEnv: ready.secretEnv }, prompt);
      if (timeoutMs === undefined) return await call;
      call.catch(() => {}); // a late failure after the timeout is not an unhandled rejection
      return await Promise.race([call, new Promise<null>((r) => { timer = setTimeout(() => r(null), timeoutMs); })]);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/not found|ENOENT|spawn/i.test(msg)) this.invalidateAgent(agentId);
      host.log('adapter', `warning: ${agentId} ask unavailable (${msg.split('\n')[0]!.slice(0, 80)})`);
      return null;
    } finally { if (timer) clearTimeout(timer); }
  }

  /** Routing memory per chat (session only): the last turn's tier, source, escalation and test result, as signals. */
  private readonly turnMemo = new Map<TaskId, { tier: Tier; source: ClassifierSource; escalated: boolean; testsFailed: boolean; model: string | null }>();

  /** Tier and models for this turn. Continuations of a turn (answer, recover) keep the turn's model: no mid-turn switch. */
  private async routeTurn(task: Task, next: NextRun, agentId: AgentId, prevRun: Run | null): Promise<TurnRoute> {
    const memo = this.turnMemo.get(task.id);
    if (next.kind === 'answer' || next.kind === 'recover') {
      return { tier: memo?.tier ?? 'normal', source: memo?.source ?? 'rules', plan: { model: task.model ?? memo?.model ?? prevRun?.startedWith.model ?? null, planModel: null, routed: false } };
    }
    const text = next.kind === 'follow-up' ? next.message : task.instruction;
    const prevFailed = prevRun?.state.status === 'failed';
    const signals = {
      filesReferenced: countFileRefs(text) + (this.d.routing?.openFiles?.(task.id) ?? 0),
      lastRunErrored: prevFailed || next.kind === 'retry',
      testsFailed: memo?.testsFailed ?? false,
      previousEscalated: memo?.escalated ?? false,
      conversationLength: task.runIds.length,
    };
    // The readiness check is awaited first (shared with the app-start warm-up), outside the classifier's timeout:
    // the 3 s budget covers the haiku call only.
    const askId = (this.d.routing?.agentIds ?? []).find((id) => this.d.adapters.get(id)?.ask) ?? null;
    const ready = askId ? await this.warmUp(askId) : null;
    const t0 = Date.now();
    const c = await classify(text, signals, ready && askId ? (p) => this.ask(askId, p) : null, this.d.routing?.classifyTimeoutMs);
    const classifierMs = Date.now() - t0;
    const models = task.model ? null : this.cachedModels(agentId);
    return { tier: c.tier, source: c.source, classifierMs, plan: planTurn(Boolean(this.d.adapters.get(agentId)?.ask), c.tier, task.model ?? null, models) };
  }

  /** Agents that can run now: installed, ready and signed in (same checks as a run start). */
  private async connectedAgents(): Promise<AgentId[]> {
    const out: AgentId[] = [];
    for (const id of this.d.routing?.agentIds ?? []) {
      const adapter = this.d.adapters.get(id);
      if (!adapter) continue;
      try {
        const probe = await adapter.probe(await this.d.hosts.create({ runId: 'probe' as RunId, secrets: [] }));
        if (probe.status === 'ready' && this.resolveAuth(adapter, probe, id).ok) out.push(id);
      } catch { /* not connected */ }
    }
    return out;
  }

  /** Prepares another agent for a failover session in the same run and workspace. Null when it can't run. */
  private async prepareSlot(agentId: AgentId, runId: RunId, taskId: TaskId, projectId: Task['projectId'], ws: Workspace, prev: AgentSlot): Promise<AgentSlot | null> {
    const adapter = this.d.adapters.get(agentId);
    if (!adapter) return null;
    try {
      const probe = await adapter.probe(await this.d.hosts.create({ runId: 'probe' as RunId, secrets: [] }));
      if (probe.status !== 'ready') return null;
      const auth = this.resolveAuth(adapter, probe, agentId);
      if (!auth.ok) return null;
      const rules = adapter.materializeRules(this.d.rules.resolve({ projectId, taskId }), probe.capabilities);
      const written = await this.d.workspaces.writeUntracked(ws, rules.files);
      if (!written.ok) return null;
      const host = await this.d.hosts.create({ runId, secrets: auth.secretEnv.map((s) => s.secret) });
      const labeoMcp = probe.capabilities.labeoMcp === 'yes' ? prev.labeoMcp : null;
      return { agentId, adapter, host, rules, authMode: auth.mode, executable: probe.executable as AbsolutePath, secretEnv: auth.secretEnv, labeoMcp };
    } catch { return null; }
  }

  /** The run record follows the session that runs now: its agent (failover) and model (routing step). */
  private async setRunAgent(runId: RunId, agentId: AgentId, model: string | null, failedOverFrom?: Run['failedOverFrom']): Promise<void> {
    if (this.d.rustRunStart) {
      await this.wrote(await this.d.rustRunStart.setAgent(runId, agentId, model, failedOverFrom));
      return;
    }
    await this.d.uow.write((tx) => {
      const r = tx.runs.get(runId);
      if (r) tx.runs.put({ ...r, agentId, startedWith: { ...r.startedWith, model }, ...(failedOverFrom ? { failedOverFrom } : {}) }, tx.runs.revisionOf(runId));
    });
  }

  /** Runs the task's next run to the end. Resolves with the run id once the run is terminal. */
  async run(taskId: TaskId): Promise<RunId> {
    const { uow, clock } = this.d;
    const task = uow.transaction((tx) => tx.tasks.get(taskId));
    if (!task || task.state.status !== 'queued') throw new Error(`task ${taskId} is not queued`);
    const next = task.state.next;
    // The run's agent: the one whose session this run continues (it may differ from the chat's agent after a failover),
    // else the chat's agent. Stored on the run record, not only on the task.
    const prevRun = task.runIds.length > 0 ? uow.transaction((tx) => tx.runs.get(task.runIds[task.runIds.length - 1]!)) : null;
    const { agentId: firstAgentId, switched } = turnStart(next, task, prevRun);
    const adapter = this.d.adapters.get(firstAgentId);
    const project = uow.transaction((tx) => tx.projects.get(task.projectId));
    if (!adapter || !project) throw new Error('agent or project missing');

    // Workspace: created on the first run, reused afterwards.
    let ws: Workspace;
    if (next.kind === 'first') {
      const created = await this.d.workspaces.create({ project, taskId, baseBranch: task.baseBranch, setup: project.workspaceSetup });
      if (!created.ok) {
        await this.blockStart(taskId, { kind: 'workspace-error', stage: 'create', message: JSON.stringify(created.error) });
        throw new Error('workspace creation failed');
      }
      ws = created.value;
      if (this.d.rustRunStart) {
        if (!await this.d.rustRunStart.saveWorkspace(ws)) throw new Error('rust save failed');
      } else {
        await uow.write((tx) => { tx.workspaces.put(ws, null); });
      }
    } else {
      const found = uow.transaction((tx) => tx.workspaces.get(next.workspaceId));
      if (!found) throw new Error('workspace missing');
      ws = found;
    }
    const startSha = ws.state.status === 'ready' || ws.state.status === 'in-use' ? ws.state.headSha : ws.baseSha;
    const probe = await adapter.probe(await this.d.hosts.create({ runId: 'probe' as RunId, secrets: [] }));
    if (probe.status !== 'ready') {
      await this.blockStart(taskId, { kind: 'agent-unavailable', availability: probe });
      throw new Error('agent unavailable');
    }
    const caps = probe.capabilities;
    const auth = this.resolveAuth(adapter, probe, firstAgentId);
    const bundle = this.d.rules.resolve({ projectId: project.id, taskId });
    const rules = adapter.materializeRules(bundle, caps);

    // Automatic routing (before the run record, so the record says which model the turn starts with).
    const route = this.d.routing ? await this.routeTurn(task, next, firstAgentId, prevRun) : null;
    const firstModel = route ? route.plan.planModel ?? route.plan.model : task.model ?? null;

    // Run record (preparing) and task → running, in one transaction.
    const runId = this.d.ids.next<RunId>();
    const at = clock.now();
    const run: Run = {
      id: runId, taskId, agentId: firstAgentId, sequence: task.runIds.length + 1, purpose: next.kind, workspaceId: ws.id, startSha,
      startedWith: {
        agentVersion: probe.version, capabilities: caps, rules: bundle,
        authMode: auth.mode, apiKeySource: auth.ok && auth.mode === 'api-key' ? auth.source : null, model: firstModel,
      },
      transcriptFile: this.d.transcriptFile(runId),
      state: { status: 'preparing', since: at },
    };
    if (this.d.rustRunStart) {
      if (!await this.d.rustRunStart.begin(run)) throw new Error('rust save failed');
    } else {
      await uow.write((tx) => {
        tx.runs.put(run, null);
        tx.appendEvent({ type: 'run.transitioned', runId, taskId, from: null, to: run.state });
        const t = tx.tasks.get(taskId) as Task;
        const rev = tx.tasks.revisionOf(taskId);
        tx.tasks.put({ ...t, runIds: [...t.runIds, runId], agentSwitch: undefined, revision: (rev ?? 0) + 1 }, rev);
        applyTask(tx, taskId, { type: 'run-started', runId, workspaceId: ws.id }, at);
      });
    }

    if (!auth.ok) return await this.failStart(task, runId, auth.failure);
    const secretEnv = auth.secretEnv;
    const host = await this.d.hosts.create({ runId, secrets: secretEnv.map((s) => s.secret) });
    if (next.kind === 'first' && project.workspaceSetup.setupCommand) {
      const setup = await runSetupCommand(host, ws.path, project.workspaceSetup.setupCommand);
      if (setup !== null) return await this.failStart(task, runId, { kind: 'workspace-error', stage: 'setup', message: setup });
    }
    const files = await this.d.workspaces.writeUntracked(ws, rules.files);
    if (!files.ok) return await this.failStart(task, runId, { kind: 'workspace-error', stage: 'setup', message: JSON.stringify(files.error) });

    let labeoMcp: LabeoMcpEndpoint | null = null;
    if (caps.labeoMcp === 'yes' && this.d.labeoMcp) {
      const ep = await this.d.labeoMcp.gateway.open({ runId, taskId, tools: LABEO_RUN_TOOLS });
      if (!ep.ok) return await this.failStart(task, runId, { kind: 'protocol-error', message: `Labeo MCP could not start: ${ep.error}` });
      labeoMcp = ep.value;
    }
    await this.d.hooks?.reached?.('before-spawn', runId);
    let turnId: string | undefined;
    if (this.d.checkpoints && this.d.turns) {
      turnId = await this.d.checkpoints.beginTurn(taskId, runId, ws.path);
      this.d.turns.set(taskId, turnId);
    }
    const fileHooks = turnId && this.d.checkpoints ? {
      beforeWrite: async (rel: string) => { await this.d.checkpoints!.beforeWrite(taskId, turnId!, ws.path, rel); },
      beforeDelete: async (rel: string) => { await this.d.checkpoints!.beforeDelete(taskId, turnId!, ws.path, rel); },
    } : undefined;
    let attached: { readonly saved: readonly SavedAttachment[]; readonly forAgent: readonly RunAttachment[] } = { saved: [], forAgent: [] };
    try { attached = this.d.attachments?.commit(taskId, runId) ?? attached; } catch { /* the message still goes out without them */ }
    const say = (kind: ActivityInput['kind'], text: string, paths: readonly string[] = [], source: ActivityInput['source'] = 'labeo', attachments?: readonly SavedAttachment[]) =>
      this.d.live?.publish({ runId, taskId, kind, source, text, paths, step: null, ...(attachments && attachments.length > 0 ? { attachments } : {}) });
    // Before the process starts: the follow-up is already in the thread. Attachments ride on this line.
    if (next.kind === 'follow-up') say('message', next.message, [], 'user', attached.saved);

    let lines: { add: number; del: number } | null = null;
    let spawned = false;

    /** Run record leaves `preparing`, so a later `finished` is legal. Once per run. */
    const markSpawned = async () => {
      if (spawned) return;
      spawned = true;
      if (this.d.rustRunStart) await this.wrote(await this.d.rustRunStart.spawned(runId));
      else await uow.write((tx) => applyRun(tx, runId, { type: 'spawned', pid: -1, sessionRef: null }, clock.now()));
      // A first run's attachments ride on this hidden start line, shown under the instruction.
      if (next.kind !== 'follow-up') say('status', START_LINE[next.kind], [], 'labeo', attached.saved);
      await this.d.hooks?.reached?.('running', runId);
    };

    /** One agent session inside this run: start, drive its events to the end, release it. Null report = failed to start. */
    const drive = async (a: AgentSlot, mode: RunSpec['mode'], model: string | null, planOnly: boolean, step: RoutingStep): Promise<
      { kind: 'start-failed'; error: string } | { kind: 'done'; report: AgentRunReport }
    > => {
      // Stop arrived while the task was already running but the process was not up yet: don't spawn.
      if (this.stopping.has(runId)) {
        await markSpawned();
        await a.host.killAll();
        return { kind: 'done', report: { outcome: { kind: 'cancelled' }, sessionRef: null, finalMessage: null, usage: null, claimedTouchedPaths: [] } };
      }
      const startedAt = Date.now();
      const started = await a.adapter.start({
        runId, workdir: ws.path, mode,
        rules: a.rules, auth: { mode: a.authMode }, executable: a.executable, labeoMcp: a.labeoMcp, model,
        // The chat's effort belongs to the chat's model; a routed model takes its own default.
        effort: model === (task.model ?? null) ? task.effort ?? null : null, secretEnv: a.secretEnv,
        limits: { wallClockMs: 60 * 60_000, idleMs: 10 * 60_000 },
        ...(this.d.approvals ? { chatAllowedCommands: this.d.approvals.commands(taskId) } : {}),
        ...(fileHooks ? { fileHooks } : {}),
        ...(attached.forAgent.length > 0 && !spawned ? { attachments: attached.forAgent } : {}),
        ...(planOnly ? { planOnly: true } : {}),
        ...(this.d.autoApprovePermissions?.() === true ? { autoApprovePermissions: true } : {}),
      }, a.host);
      if (!started.ok) return { kind: 'start-failed', error: JSON.stringify(started.error) };
      const session = guardSession(started.value, a.host.exited(), () => clock.now());
      const live: Live = { session, host: a.host, tokens: new Map(), secrets: a.secretEnv.map((s) => s.secret) };
      this.live.set(runId, live);
      await markSpawned();
      // Stop clicked during adapter.start, before this session was registered: end it now.
      if (this.stopping.has(runId)) await session.cancel();
      let report: AgentRunReport | null = null;
      try {
        for await (const e of session.events) {
          if (e.kind === 'session-started' && e.sessionRef !== null) {
            // Not a transition: the running run learns its session id (needed to resume after a crash).
            const ref = e.sessionRef;
            if (this.d.rustRunStart) await this.wrote(await this.d.rustRunStart.sessionRef(runId, ref));
            else await uow.write((tx) => {
              const r = tx.runs.get(runId);
              if (r && (r.state.status === 'running' || r.state.status === 'awaiting-input')) tx.runs.put({ ...r, state: { ...r.state, sessionRef: ref } }, tx.runs.revisionOf(runId));
            });
          } else if (e.kind === 'decision-needed') {
            const decisionId = this.d.ids.next<DecisionId>();
            live.tokens.set(decisionId, e.token);
            const req = { id: decisionId, taskId, origin: { kind: 'agent-live', runId, token: e.token }, prompt: e.prompt, explanation: null, status: { state: 'open' }, createdAt: clock.now() } as AnyDecisionRequest;
            if (this.d.rustRunStart) await this.wrote(await this.d.rustRunStart.openDecision(req));
            else await uow.write((tx) => {
              tx.decisions.put(req, null);
              tx.appendEvent({ type: 'decision.opened', decisionId, taskId });
              applyRun(tx, runId, { type: 'decision-needed', decisionId }, clock.now());
              applyTask(tx, taskId, { type: 'run-awaiting-input', runId, decisionId, decisionKind: e.prompt.kind }, clock.now());
            });
            say('decision', decisionLine(e.prompt));
            await this.d.hooks?.reached?.('awaiting-input', runId);
          } else if (e.kind === 'activity') {
            if (e.lines) { const prev = lines as { add: number; del: number } | null; lines = { add: (prev?.add ?? 0) + e.lines.add, del: (prev?.del ?? 0) + e.lines.del }; }
            if (e.touchedPaths.length > 0) await this.d.live?.publish({ runId, taskId, kind: 'files', source: 'agent-stream', text: e.label, paths: e.touchedPaths, step: null, ...(e.lines ? { lines: e.lines } : {}) });
            else say('tool', e.label, e.touchedPaths, 'agent-stream');
          } else if (e.kind === 'assistant-text') {
            say('message', e.text, [], 'agent-stream');
          } else if (e.kind === 'warning') {
            say('status', e.message);
          } else if (e.kind === 'finished') {
            report = e.report;
          }
        }
      } catch {
        // A failure while handling an event (e.g. presenting a prompt) must not orphan the run: before, the throw skipped
        // the cleanup below, leaving the decision "open" and the agent waiting, with no live session to answer it.
        try { await session.cancel(); } catch { /* already ended */ }
      } finally {
        this.live.delete(runId);
      }
      // A decision whose process is gone can't be answered any more (live approval, blocked Labeo MCP call).
      if (this.d.rustRunStart) await this.wrote(await this.d.rustRunStart.sessionEnded(runId));
      else await uow.write((tx) => {
        for (const d of tx.decisions.listOpen()) {
          if ((d.origin.kind === 'agent-live' || d.origin.kind === 'labeo-mcp') && d.origin.runId === runId) {
            tx.decisions.put({ ...d, status: { state: 'void', reason: 'superseded', at: clock.now() } } as AnyDecisionRequest, tx.decisions.revisionOf(d.id));
            tx.appendEvent({ type: 'decision.closed', decisionId: d.id, taskId: d.taskId });
          }
        }
        // The session ended while it waited for an answer (cancel, crash, the agent gave up): it no longer waits, so it and
        // its task go back to running before the run's end (or the next session of this run) is applied.
        const r = tx.runs.get(runId);
        if (r?.state.status === 'awaiting-input') {
          const decisionId = r.state.decisionId;
          applyRun(tx, runId, { type: 'decision-deferred' }, clock.now());
          const t = tx.tasks.get(taskId);
          if (t?.state.status === 'needs-decision' && t.state.waitingRunId === runId) applyTask(tx, taskId, { type: 'decision-deferred', decisionId }, clock.now());
        }
      });
      await a.host.killAll(); // anything the agent left running dies with the session (D2)
      const rep: AgentRunReport = report ?? { outcome: { kind: 'crashed', exitCode: null }, sessionRef: null, finalMessage: null, usage: null, claimedTouchedPaths: [] };
      if (rep.usage && this.d.usageLog) {
        try {
          this.d.usageLog.record({
            runId, chatId: taskId, chatTitle: task.title, agentId: a.agentId, at: clock.now(), sessionRef: rep.sessionRef ?? null,
            requestedModel: model, usage: rep.usage.durationMs == null ? { ...rep.usage, durationMs: Date.now() - startedAt } : rep.usage, lines,
            ...(route ? { routing: { tier: step.tier, source: route.source, step: step.kind, escalated: step.escalated, failover: step.failover, ...(route.classifierMs !== undefined ? { classifierMs: route.classifierMs } : {}) } } : {}),
          });
        } catch { /* the usage overview misses this session; the run itself goes on */ }
      }
      return { kind: 'done', report: rep };
    };

    // The sessions of this turn: one, or (routing) plan → implement, one escalation, one failover. Each step starts only
    // after the previous session ended: models and agents never change mid-session.
    let slot: AgentSlot = { agentId: firstAgentId, adapter, host, rules, authMode: auth.mode, executable: probe.executable as AbsolutePath, secretEnv, labeoMcp };
    const baseMode: RunSpec['mode'] = switched && next.kind === 'follow-up'
      ? switchMode(task, next.message, this.d.routing?.summary?.(taskId) ?? '', this.d.routing?.changedFiles?.(taskId) ?? [])
      : this.modeFor(next, task);
    let tier = route?.tier ?? 'normal';
    let plan = route?.plan ?? { model: task.model ?? null, planModel: null, routed: false };
    let escalated = false;
    let failedOver = false;
    let step: { mode: RunSpec['mode']; model: string | null; planOnly: boolean } = plan.planModel
      ? { mode: withText(baseMode, planInstruction), model: plan.planModel, planOnly: true }
      : { mode: baseMode, model: plan.model, planOnly: false };
    let report: AgentRunReport | null = null;
    let startError: string | null = null;
    for (let guard = 0; guard < 6; guard++) {
      const r = await drive(slot, step.mode, step.model, step.planOnly, { kind: step.planOnly ? 'plan' : 'implement', tier, escalated, failover: failedOver });
      if (r.kind === 'start-failed') {
        // Nothing ran yet: an unknown first start keeps today's behaviour (protocol error); a later one ends the run.
        if (!report && !failedOver) { startError = r.error; break; }
        report = report ?? { outcome: { kind: 'crashed', exitCode: null }, sessionRef: null, finalMessage: null, usage: null, claimedTouchedPaths: [] };
        break;
      }
      report = r.report;
      if (!route) break;
      const state: TurnState = { agentId: slot.agentId, tier, plan, planning: step.planOnly, escalated, failedOver };
      const stopped = this.stopping.has(runId);
      const connected = !stopped && !failedOver && isFailoverOutcome(report.outcome) ? await this.connectedAgents() : [];
      const action = decideNext(state, report, { stopped, connected });
      if (action.kind === 'stop') break;
      let failedOverFrom: Run['failedOverFrom'];
      if (action.kind === 'failover') {
        failedOverFrom = { agentId: slot.agentId, reason: failoverReasonOf(report.outcome) };
        const prepared = await this.prepareSlot(action.agentId, runId, taskId, project.id, ws, slot);
        if (!prepared) break;
        failedOver = true;
        slot = prepared;
        plan = { ...planTurn(Boolean(this.d.adapters.get(action.agentId)?.ask), tier, null, this.cachedModels(action.agentId)), planModel: null }; // no cross-agent plan → implement handoff
        const request = next.kind === 'follow-up' ? next.message : task.instruction;
        step = { mode: { kind: 'fresh', instruction: failoverSeed(task.instruction, this.d.routing?.summary?.(taskId) ?? '', request, { files: this.d.routing?.changedFiles?.(taskId) ?? [] }) }, model: plan.model, planOnly: false };
        say('status', `Continuing with ${action.agentId} (the other agent stopped).`);
      } else if (action.kind === 'implement') {
        step = action.plan && report.sessionRef
          ? { mode: { kind: 'resume', sessionRef: report.sessionRef, message: implementMessage(action.plan) }, model: plan.model, planOnly: false }
          : { mode: baseMode, model: plan.model, planOnly: false };
      } else {
        escalated = true;
        tier = action.tier;
        plan = planTurn(Boolean(this.d.adapters.get(slot.agentId)?.ask), tier, null, this.cachedModels(slot.agentId));
        const cont: RunSpec['mode'] = { kind: 'resume', sessionRef: report.sessionRef!, message: ESCALATE_MESSAGE };
        step = plan.planModel
          ? { mode: withText(cont, planInstruction), model: plan.planModel, planOnly: true }
          : { mode: cont, model: plan.model, planOnly: false };
      }
      await this.setRunAgent(runId, slot.agentId, step.model, failedOverFrom);
    }
    if (route) this.turnMemo.set(taskId, { tier, source: route.source, escalated, testsFailed: reportsTestFailure(report?.finalMessage), model: plan.model });
    if (startError !== null) { await this.d.labeoMcp?.gateway.close(runId); return await this.failStart(task, runId, { kind: 'protocol-error', message: startError }); }
    await this.d.labeoMcp?.gateway.close(runId); // revoked: later calls get run-ended
    if (!report) report = { outcome: { kind: 'crashed', exitCode: null }, sessionRef: null, finalMessage: null, usage: null, claimedTouchedPaths: [] };
    // Stop (M6): the user ended the run early. Keep and collect what it did instead of cancelling the task.
    if (this.stopping.delete(runId) && report.outcome.kind === 'cancelled') report = { ...report, outcome: { kind: 'completed' } };
    // A Labeo MCP question that outlived the agent's tool timeout: the turn ended with a question for the user.
    const deferred = uow.transaction((tx) => tx.decisions.listOpen().find((d) => d.origin.kind === 'agent-turn-ended' && d.origin.runId === runId)) ?? null;
    if (deferred && report.outcome.kind === 'completed') {
      const question = deferred.prompt.kind === 'question' || deferred.prompt.kind === 'choice' ? deferred.prompt.text : '';
      report = { ...report, outcome: { kind: 'asked-user', question } };
    }
    const finalReport = report;
    say('status', END_LINE[finalReport.outcome.kind] + (finalReport.outcome.kind === 'agent-error' ? ` ${finalReport.outcome.message.slice(0, 200)}` : ''));
    let afterFinish: Run;
    if (this.d.rustRunStart) {
      this.commit(await this.d.rustRunStart.finished(runId, finalReport));
      const stored = uow.transaction((tx) => tx.runs.get(runId));
      if (!stored) throw new Error('rust save failed');
      afterFinish = stored;
    } else {
      afterFinish = await uow.write((tx) => applyRun(tx, runId, { type: 'finished', report: finalReport }, clock.now()));
    }
    if (afterFinish.state.status === 'collecting') {
      await this.d.hooks?.reached?.('collecting', runId);
      await this.collect(task, runId, ws, startSha, finalReport.finalMessage, finalReport.usage, finalReport.outcome.kind === 'asked-user' ? deferred?.id ?? null : null);
    } else if (afterFinish.state.status === 'failed') {
      const failure = afterFinish.state.failure;
      if (this.d.rustRunStart) this.commit(await this.d.rustRunStart.runFailed(taskId, runId, run.sequence, failure));
      else await uow.write((tx) => applyTask(tx, taskId, { type: 'run-failed', runId, attempt: run.sequence, failure, retryAt: null }, clock.now()));
    } else if (afterFinish.state.status === 'cancelled') {
      if (this.d.rustRunStart) this.commit(await this.d.rustRunStart.cancelTask(taskId));
      else await uow.write((tx) => applyTask(tx, taskId, { type: 'cancel' }, clock.now()));
    }
    await this.d.hooks?.reached?.('finished', runId);
    return runId;
  }

  private async collect(task: Task, runId: RunId, ws: Workspace, startSha: Workspace['baseSha'], finalMessage: string | null, usage: Usage | null, askedDecisionId: DecisionId | null = null): Promise<void> {
    const { uow, clock } = this.d;
    const snap = await this.d.workspaces.snapshot(ws, `labeo: run ${runId}`);
    this.d.turns?.delete(task.id);
    if (!snap.ok) {
      const runFailure: Failure = { kind: 'workspace-error', stage: 'snapshot', message: JSON.stringify(snap.error) };
      const taskFailure: Failure = { kind: 'workspace-error', stage: 'snapshot', message: 'checkpoint failed' };
      if (this.d.rustRunStart) this.commit(await this.d.rustRunStart.collectFailed(runId, task.id, runFailure, taskFailure));
      else await uow.write((tx) => {
        applyRun(tx, runId, { type: 'collect-failed', failure: runFailure }, clock.now());
        applyTask(tx, task.id, { type: 'run-failed', runId, attempt: 1, failure: taskFailure, retryAt: null }, clock.now());
      });
      return;
    }
    const files = snap.value.changed ? await this.d.workspaces.diff(ws, startSha, snap.value.sha) : [];
    const turnMeta = this.d.checkpoints && String(snap.value.sha).startsWith('ckpt:')
      ? this.d.checkpoints.getTurn(task.id, String(snap.value.sha).slice(5))
      : null;
    const skipped = turnMeta?.files.filter((f) => f.kind === 'not-checkpointed') ?? [];
    let filesNotice: { text: string; paths: string[] } | undefined;
    const asked = askedDecisionId !== null
      ? { kind: 'asked-user' as const, decisionId: askedDecisionId, snapshotSha: snap.value.changed ? snap.value.sha : null }
      : null;
    const [first, ...rest] = asked ? [] : files;
    if (!asked && first) {
      const warn = skipped.length > 0 ? ` (${skipped.length} not checkpointed)` : '';
      filesNotice = { text: `Changed ${files.length} file${files.length === 1 ? '' : 's'}${warn}.`, paths: files.map((f) => (f.kind === 'renamed' ? f.to : f.path)) };
    }
    const changeSet = !asked && first ? buildChangeSet(this.d.ids.next<ChangeSetId>(), task, runId, ws, startSha, snap.value.sha, [first, ...rest], finalMessage, clock.now()) : null;
    const result: RunResult = asked ?? (changeSet ? { kind: 'changes', changeSetId: changeSet.id } : { kind: 'no-changes' });
    if (this.d.rustRunStart) {
      this.commit(await this.d.rustRunStart.collected({ runId, taskId: task.id, workspaceId: ws.id, headSha: snap.value.sha, usage, result, changeSet }));
    } else await uow.write((tx) => {
      const prev = tx.workspaces.get(ws.id) ?? ws;
      tx.workspaces.put({ ...prev, state: { status: 'ready', since: clock.now(), headSha: snap.value.sha } }, tx.workspaces.revisionOf(ws.id));
      if (changeSet) {
        tx.changeSets.put(changeSet, null);
        tx.appendEvent({ type: 'changeset.created', changeSetId: changeSet.id, runId, taskId: task.id });
      }
      applyRun(tx, runId, { type: 'collected', result, usage }, clock.now());
      applyTask(tx, task.id, { type: 'run-finished', runId, result }, clock.now());
    });
    if (filesNotice) {
      await this.d.live?.publish({ runId, taskId: task.id, kind: 'files', source: 'labeo', text: filesNotice.text, paths: filesNotice.paths, step: null });
      if (skipped.length > 0) {
        this.d.live?.publish({
          runId, taskId: task.id, kind: 'status', source: 'labeo',
          text: `Some files were not checkpointed (ignored, too large, or changed outside write tools): ${skipped.map((f) => f.path).slice(0, 5).join(', ')}${skipped.length > 5 ? '…' : ''}`,
          paths: skipped.map((f) => f.path), step: null,
        });
      }
    }
  }

  /** Picks the run's auth mode from the user's choice, the adapter's offers and the build's legal gate (docs/07). */
  private resolveAuth(adapter: AgentAdapter, probe: Extract<AgentAvailability, { status: 'ready' }>, agentId: Task['agentId']):
    | { ok: true; mode: 'api-key' | 'subscription-login'; secretEnv: { envVar: string; secret: SecretRef }[]; source: ApiKeySource | null }
    | { ok: false; mode: 'api-key' | 'subscription-login'; failure: Failure } {
    const choice = this.d.credentials.authFor(agentId);
    const sub = adapter.authModes.find((m) => m.mode === 'subscription-login');
    const subAllowed = sub?.mode === 'subscription-login'
      && (sub.legalStatus === 'cleared' || (sub.legalStatus === 'pending-legal-review' && this.d.allowPendingAuthModes));
    const addKey = (detail: string): Failure => ({ kind: 'auth-required', loginHint: 'agent.auth.addApiKey', detail });
    // Same rule as the composer's readiness (agentReady): nothing chosen in Labeo + the agent's own CLI reports a login
    // + its login mode is allowed in this build -> run with the CLI login. Without this, the picker offered the agent
    // and the start was then blocked with "Sign in again or add an API key".
    if (choice === null) {
      if (subAllowed && probe.auth.kind === 'signed-in') return { ok: true, mode: 'subscription-login', secretEnv: [], source: null };
      return { ok: false, mode: 'api-key', failure: addKey(
        probe.auth.kind === 'signed-in' && !subAllowed
          ? "The agent's own CLI login is not available in this build (pending legal review). Add an API key in Settings."
          : subAllowed && sub?.mode === 'subscription-login'
            ? `The agent's CLI is not signed in. Run \`${sub.userLoginCommand}\` in your terminal, or add an API key in Settings.`
            : "No API key is set and the agent's CLI reports no login.") };
    }
    // A signed-in key past its expiry blocks the run before anything starts (checked before every run).
    if (choice.mode === 'expired') return { ok: false, mode: 'api-key', failure: { kind: 'auth-required', loginHint: 'agent.auth.signInAgain', detail: 'The signed-in key has expired.' } };
    if (choice.mode === 'api-key') {
      const offer = adapter.authModes.find((m) => m.mode === 'api-key');
      if (!offer || offer.mode !== 'api-key') return { ok: false, mode: 'api-key', failure: addKey('This agent does not accept an API key.') };
      return { ok: true, mode: 'api-key', secretEnv: [{ envVar: offer.envVar, secret: choice.secret }], source: choice.source };
    }
    if (!sub || sub.mode !== 'subscription-login') return { ok: false, mode: 'subscription-login', failure: addKey('This agent has no CLI login mode.') };
    if (!subAllowed) return { ok: false, mode: 'subscription-login', failure: addKey("The agent's own CLI login is not available in this build (pending legal review). Add an API key in Settings.") };
    // Labeo never runs the vendor login; it shows the command and re-probes (docs/07 gating rule 3).
    if (probe.auth.kind === 'signed-out') return { ok: false, mode: 'subscription-login', failure: { kind: 'auth-required', loginHint: sub.userLoginCommand, detail: `The agent's CLI is not signed in. Run \`${sub.userLoginCommand}\` in your terminal.` } };
    return { ok: true, mode: 'subscription-login', secretEnv: [], source: null };
  }

  private async wrote(ok: boolean): Promise<void> {
    if (!ok) throw new Error('rust save failed');
  }

  private commit(kind: RustSave): void {
    rustWrote(kind, this.d.onSaveError);
  }

  private answered(kind: RustSave): boolean {
    return rustAnswered(kind, this.d.onSaveError);
  }

  /** Queued task cannot start. Rust applies the rule when it owns saves. A failed save is not written here instead. */
  private async blockStart(taskId: TaskId, failure: Failure): Promise<void> {
    if (this.d.rustRunStart) {
      if (!await this.d.rustRunStart.startBlocked(taskId, failure)) throw new Error('rust save failed');
      return;
    }
    await this.d.uow.write((tx) => applyTask(tx, taskId, { type: 'start-blocked', failure }, this.d.clock.now()));
  }

  private async failStart(task: Task, runId: RunId, failure: Failure): Promise<RunId> {
    const { uow, clock } = this.d;
    if (this.d.rustRunStart) {
      if (!await this.d.rustRunStart.prepareFailed(task.id, runId, failure)) throw new Error('rust save failed');
      return runId;
    }
    await uow.write((tx) => {
      applyRun(tx, runId, { type: 'prepare-failed', failure }, clock.now());
      applyTask(tx, task.id, { type: 'run-failed', runId, attempt: 1, failure, retryAt: null }, clock.now());
    });
    return runId;
  }

  /** What the agent receives for this run: a fresh instruction, or a message continuing its session. */
  private modeFor(next: NextRun, task: Task): RunSpec['mode'] {
    if (next.kind === 'follow-up') return followUpMode(next, task);
    if (next.kind === 'recover' && next.resumeSession) return { kind: 'resume', sessionRef: next.resumeSession, message: 'Labeo was restarted while you were working. Continue the task from where you stopped.' };
    if (next.kind === 'answer') {
      const d = this.d.uow.transaction((tx) => tx.decisions.get(next.decisionId));
      return { kind: 'resume', sessionRef: next.resumeSession, message: answerMessage(d) };
    }
    return { kind: 'fresh', instruction: task.instruction };
  }

  /** Delivers the user's answer: to the waiting process (live approval or a blocked Labeo MCP call), or as a resume run. */
  async answer(decisionId: DecisionId, answer: DecisionAnswer): Promise<boolean> {
    const { uow, clock } = this.d;
    const decision = uow.transaction((tx) => tx.decisions.get(decisionId));
    if (!decision || decision.status.state !== 'open') return false;
    if (decision.origin.kind === 'labeo-mcp') {
      if (answer.kind !== 'question' && answer.kind !== 'choice') return false;
      const origin = decision.origin;
      if (!this.d.labeoMcp?.resolve(origin.callId, answer)) return false; // the call already returned `pending` or the run ended
      if (this.d.rustRunStart) return this.answered(await this.d.rustRunStart.answerLive(decisionId, answer));
      await uow.write((tx) => {
        tx.decisions.put({ ...decision, status: { state: 'answered', answer, answeredAt: clock.now() } } as AnyDecisionRequest, tx.decisions.revisionOf(decisionId));
        tx.appendEvent({ type: 'decision.closed', decisionId, taskId: decision.taskId });
        applyRun(tx, origin.runId, { type: 'answer-delivered' }, clock.now());
        applyTask(tx, decision.taskId, { type: 'decision-answered', decisionId, then: { kind: 'continue-live' } }, clock.now());
      });
      return true;
    }
    if (decision.origin.kind === 'agent-turn-ended') {
      if (answer.kind !== 'question' && answer.kind !== 'choice') return false;
      const origin = decision.origin;
      if (this.d.rustRunStart) return this.answered(await this.d.rustRunStart.answerTurnEnded(decisionId, answer));
      return await uow.write((tx) => {
        const task = tx.tasks.get(decision.taskId);
        const run = tx.runs.get(origin.runId);
        if (task?.state.status !== 'needs-decision' || task.state.workspaceId === null || !run) return false;
        const sessionRef = run.state.status === 'succeeded' ? run.state.sessionRef : null;
        const answered = { ...decision, status: { state: 'answered', answer, answeredAt: clock.now() } } as AnyDecisionRequest;
        tx.decisions.put(answered, tx.decisions.revisionOf(decisionId));
        tx.appendEvent({ type: 'decision.closed', decisionId, taskId: decision.taskId });
        const workspaceId = task.state.workspaceId;
        const next = sessionRef && run.startedWith.capabilities.resumeSession === 'yes'
          ? { kind: 'answer' as const, workspaceId, decisionId, resumeSession: sessionRef }
          : { kind: 'follow-up' as const, workspaceId, message: answerMessage(answered), resumeSession: null };
        applyTask(tx, decision.taskId, { type: 'decision-answered', decisionId, then: { kind: 'queue', next } }, clock.now());
        return true;
      });
    }
    if (decision.origin.kind !== 'agent-live') return false;
    const runId = decision.origin.runId;
    const live = this.live.get(runId);
    const token = live?.tokens.get(decisionId);
    if (!live || !token) return false;
    // Idempotent: a second answer while the first is being delivered (double click, toast + card) is ignored.
    if (this.answering.has(decisionId)) return true;
    this.answering.add(decisionId);
    try { return await this.deliverLive(decisionId, decision, runId, live, token, answer); }
    finally { this.answering.delete(decisionId); }
  }

  private async deliverLive(
    decisionId: DecisionId, decision: AnyDecisionRequest, runId: RunId, live: Live, token: AgentDecisionToken, answer: DecisionAnswer,
  ): Promise<boolean> {
    const { uow, clock } = this.d;
    const delivered = answer;
    const r = await live.session.answer(token, delivered);
    if (!r.ok) return false;
    // "Allow for this chat" on a command: remember its exact prefix for this chat's later runs (never a whole shell).
    const p = decision.prompt as { kind?: string; tool?: string; detail?: string };
    if (delivered.kind === 'permission' && delivered.allow && delivered.remember === 'task'
      && p.kind === 'permission' && (p.tool === 'Bash' || p.tool === 'PowerShell') && typeof p.detail === 'string') {
      try { this.d.approvals?.allowCommand(decision.taskId, p.detail); } catch { /* the answer still counts for this run */ }
    }
    if (this.d.rustRunStart) return this.answered(await this.d.rustRunStart.answerLive(decisionId, delivered));
    await uow.write((tx) => {
      tx.decisions.put({ ...decision, status: { state: 'answered', answer: delivered, answeredAt: clock.now() } } as AnyDecisionRequest, tx.decisions.revisionOf(decisionId));
      tx.appendEvent({ type: 'decision.closed', decisionId, taskId: decision.taskId });
      applyRun(tx, runId, { type: 'answer-delivered' }, clock.now());
      applyTask(tx, decision.taskId, { type: 'decision-answered', decisionId, then: { kind: 'continue-live' } }, clock.now());
    });
    return true;
  }

  async cancel(runId: RunId): Promise<void> {
    const live = this.live.get(runId);
    if (!live) return;
    await this.d.labeoMcp?.gateway.close(runId); // see stop()
    await live.session.cancel();
  }

  /** Whether a run of this orchestrator is live (its process is up). */
  isLive(runId: RunId): boolean { return this.live.has(runId); }

  /**
   * Stop (M6): end the run now but keep its work. The agent is interrupted like a cancel, and the run is then collected
   * as finished, so the task goes to review (or done with no changes) instead of cancelled. If the run was waiting for
   * an answer, that decision is withdrawn first (the task returns to running so the run can finish).
   */
  async stop(runId: RunId): Promise<boolean> {
    let live = this.live.get(runId);
    if (!live) {
      // The chat is already "running" while the agent process is still starting. Remember the stop; `drive` won't spawn.
      const preparing = this.d.uow.transaction((tx) => tx.runs.get(runId)?.state.status === 'preparing');
      if (!preparing) return false;
      this.stopping.add(runId);
      live = this.live.get(runId);
      if (!live) return true;
    }
    const { uow, clock } = this.d;
    this.stopping.add(runId);
    if (this.d.rustRunStart) this.commit(await this.d.rustRunStart.stopWaiting(runId));
    else await uow.write((tx) => {
      const run = tx.runs.get(runId);
      if (run?.state.status !== 'awaiting-input') return;
      const decisionId = run.state.decisionId;
      const d = tx.decisions.get(decisionId);
      if (d && d.status.state === 'open') {
        tx.decisions.put({ ...d, status: { state: 'void', reason: 'superseded', at: clock.now() } } as AnyDecisionRequest, tx.decisions.revisionOf(decisionId));
        tx.appendEvent({ type: 'decision.closed', decisionId, taskId: run.taskId });
      }
      applyRun(tx, runId, { type: 'decision-deferred' }, clock.now());
      const task = tx.tasks.get(run.taskId);
      if (task?.state.status === 'needs-decision' && task.state.waitingRunId === runId) applyTask(tx, run.taskId, { type: 'decision-deferred', decisionId }, clock.now());
    });
    // Revoke the run's Labeo MCP endpoint first: a blocked labeo_request_decision call gets `run-ended` while the
    // relay is still alive, instead of its pipe breaking mid-call when the agent is killed.
    await this.d.labeoMcp?.gateway.close(runId);
    await live.session.cancel();
    return true;
  }

  /** Cancels every live run started with this secret (sign out, docs/03). Returns how many were cancelled. */
  async cancelRunsUsing(ref: SecretRef): Promise<number> {
    const hit = [...this.live.entries()].filter(([, l]) => l.secrets.includes(ref));
    await Promise.all(hit.map(async ([runId, l]) => { await this.d.labeoMcp?.gateway.close(runId); await l.session.cancel(); }));
    return hit.length;
  }
}

/**
 * Splits a setup command into a program and its arguments, honouring double quotes. No shell: operators that would
 * need one (`&&`, `|`, `>`, `;`, …) are refused, so a project setting can never smuggle in a second command.
 */
export function splitCommand(command: string): string[] | null {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  let started = false;
  for (const ch of command.trim()) {
    if (ch === '"') { quoted = !quoted; started = true; continue; }
    if (!quoted && /\s/.test(ch)) { if (started) { out.push(cur); cur = ''; started = false; } continue; }
    if (!quoted && /[&|<>;`^%]/.test(ch)) return null;
    cur += ch;
    started = true;
  }
  if (quoted) return null;
  if (started) out.push(cur);
  return out.length > 0 ? out : null;
}

const SETUP_TIMEOUT_MS = 15 * 60_000;

/** Runs the project's setup command once in a new worktree, through the run's supervised host. Null = success. */
async function runSetupCommand(host: AdapterHost, cwd: AbsolutePath, command: string): Promise<string | null> {
  const argv = splitCommand(command);
  if (!argv) return 'The setup command must be one program with its arguments (no shell operators).';
  const [program, ...args] = argv as [string, ...string[]];
  const exe = await host.resolveExecutable([program]);
  if (!exe) return `The setup command's program was not found: ${program}`;
  host.log('adapter', `workspace setup: ${program} (${args.length} args)`);
  const r = await host.exec({ executable: exe, args, cwd, env: {}, secretEnv: [], io: 'pipes', timeoutMs: SETUP_TIMEOUT_MS });
  return r.exitCode === 0 ? null : `The setup command exited with ${r.exitCode ?? 'no exit code (timed out or killed)'}.`;
}

/**
 * A follow-up turn in the same chat. With the chat's stored agent session it resumes that session (Claude Code: Agent SDK
 * `resume: session_id`; Cursor: `Agent.resume(agentId)`), so the agent keeps the whole conversation. Without one
 * (the agent never reported a session) it starts fresh with the original request and the new message as context.
 */
/**
 * Which agent a run starts on. A run that resumes a session (answer, follow-up/recover with a session) continues the
 * previous run's agent (it may differ from the chat's agent after a failover). `switched`: the user picked a model of
 * another agent for this follow-up (`task.agentSwitch`): the run starts a fresh session on `task.agentId` instead.
 */
export function turnStart(next: NextRun, task: Pick<Task, 'agentId' | 'agentSwitch'>, prevRun: Pick<Run, 'agentId'> | null): { readonly agentId: AgentId; readonly switched: boolean } {
  const switched = next.kind === 'follow-up' && task.agentSwitch !== undefined && prevRun !== null && prevRun.agentId !== task.agentId;
  const resumes = !switched && (next.kind === 'answer' || ((next.kind === 'follow-up' || next.kind === 'recover') && next.resumeSession !== null));
  return { agentId: resumes && prevRun ? prevRun.agentId : task.agentId, switched };
}

/** First session on the agent the user switched to: the failover handoff (task, summary, files changed, request). */
export function switchMode(task: Pick<Task, 'instruction'>, message: string, summary: string, files: readonly string[]): RunSpec['mode'] {
  return { kind: 'fresh', instruction: failoverSeed(task.instruction, summary, message, { why: 'switch', files }) };
}

export function followUpMode(next: Extract<NextRun, { kind: 'follow-up' }>, task: Pick<Task, 'instruction'>): RunSpec['mode'] {
  return next.resumeSession
    ? { kind: 'resume', sessionRef: next.resumeSession, message: next.message }
    : { kind: 'fresh', instruction: `${task.instruction}\n\n${next.message}` };
}

/** First status line of a run in the live view. */
const START_LINE: Record<NextRun['kind'], string> = {
  first: 'Started.', retry: 'Retrying.', 'follow-up': 'Continuing with your follow-up.', answer: 'Continuing with your answer.',
  recover: 'Resuming after a restart.',
};
/** Last status line of a run (before collecting). */
const END_LINE: Record<AgentRunReport['outcome']['kind'], string> = {
  completed: 'Finished.', 'asked-user': 'Waiting for your answer.', cancelled: 'Cancelled.', 'agent-error': 'Stopped with an error:', crashed: 'The agent closed unexpectedly.',
};
/** The older permission prompt shape (`action`), still possible in stored decisions. */
type PermissionAction =
  | { type: 'run-command'; command: string } | { type: 'write-outside-workspace'; path: string } | { type: 'network'; host: string }
  | { type: 'mcp-tool'; tool: string } | { type: 'file-change'; paths: readonly string[] } | { type: 'install-dependency'; packageName: string }
  | { type: 'other'; description: string };
function decisionLine(p: Extract<AgentEvent, { kind: 'decision-needed' }>['prompt']): string {
  if (p.kind === 'permission') {
    // Current shape: { tool, detail }. Only older prompts carry `action`; reading `action.type` on the current shape
    // threw here, which aborted the run loop right after the decision was saved (the prompt became unanswerable).
    const a = (p as { action?: PermissionAction }).action;
    if (!a) return `Asks to ${[p.tool, p.detail].filter(Boolean).join(': ') || 'use a tool'}.`;
    const what = a.type === 'run-command' ? `run ${a.command}` : a.type === 'write-outside-workspace' ? `write ${a.path}` : a.type === 'network' ? `reach ${a.host}` : a.type === 'mcp-tool' ? `use ${a.tool}` : a.type === 'file-change' ? `change ${a.paths.length} files` : a.type === 'install-dependency' ? `install ${a.packageName}` : a.description;
    return `Asks to ${what}.`;
  }
  return `Asks: ${p.text}`;
}

/** The message a resume run sends after the user answered a question the agent asked (Labeo MCP or end of turn). */
function answerMessage(d: AnyDecisionRequest | null): string {
  if (!d || (d.prompt.kind !== 'question' && d.prompt.kind !== 'choice')) return 'The user answered your question. Continue the task.';
  const a = d.status.state === 'answered' ? d.status.answer : null;
  const text = a?.kind === 'choice' && d.prompt.kind === 'choice' ? d.prompt.options.find((o) => o.id === a.optionId)?.label ?? a.optionId : a?.kind === 'question' ? a.text : '';
  return `You asked: "${d.prompt.text}"\nThe user answered: "${text}"\nContinue the task with this answer.`;
}

function buildChangeSet(id: ChangeSetId, task: Task, runId: RunId, ws: Workspace, from: Workspace['baseSha'], to: Workspace['baseSha'], files: NonEmptyArray<FileChange>, finalMessage: string | null, at: IsoTimestamp): ChangeSet {
  const stats = files.reduce((s, f) => ({ filesChanged: s.filesChanged + 1, additions: s.additions + (f.lines.binary ? 0 : f.lines.additions), deletions: s.deletions + (f.lines.binary ? 0 : f.lines.deletions) }), { filesChanged: 0, additions: 0, deletions: 0 });
  const fromAgent = finalMessage?.trim().split('\n')[0]?.slice(0, 120);
  const oneLine = (fromAgent || `Changed ${stats.filesChanged} file${stats.filesChanged === 1 ? '' : 's'}`) as OneLine;
  return {
    id, taskId: task.id, runId, from, to, branch: ws.branch, cumulativeFrom: ws.baseSha, files, stats,
    summary: { oneLine, source: fromAgent ? { kind: 'agent-final-message' } : { kind: 'heuristic' } },
    preview: { status: 'not-configured' }, checks: [], createdAt: at,
  };
}
