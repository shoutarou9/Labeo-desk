// The Labeo chat: the user writes here, each message goes to the agent picked in the composer (router.ts; Auto picks a
// connected AI for this message), and the turn runs in this chat. The run itself happens in the chat's agent session (a Task
// created or reused through TaskViewService so the same run/worker code runs it); a session is never a separate chat in
// the UI. Its status, answer and open decisions show here, with the agent and model that ran each reply.
import type { AgentAdapter } from '../../core/types/adapter';
import type { AnyDecisionRequest, DecisionAnswer } from '../../core/types/decision';
import { decisionQuestionText, endsWithQuestion, isQuestionDecision, replaceDecisionBlock } from '../../core/policy/question-text';
import type { ActivityEntry } from '../../core/types/events';
import type {
  ExplainCard, FallbackReason, HandoffBlock, HandoffStatus, LabeoChat, LabeoModelPick, LabeoModelPicks, LabeoChatSummary, LabeoChatView, LabeoEntry, LabeoItemView, ReplyTiming, RouteBy,
} from '../../core/types/labeo-chat';
import type { Clock, IdFactory, LabeoChatStore } from '../../core/types/ports';
import type { AgentId, DecisionId, ProjectId, Result, RunId, TaskId } from '../../core/types/primitives';
import type { NewTaskRequest, TaskDetail } from '../../core/types/task-view';
import type { Failure, Run, RunState, Task } from '../../core/types/task';
import { rustWrote, type RustRunStart, type Uow } from '../orchestrator/run-orchestrator';
import { withTargetFiles } from '../../core/policy/chat-files';
import { buildHandoffNote, type HandoffNoteTurn } from './handoff-note';
import { parseMention, route, type RouteAgent } from './router';

type Handoff = Extract<LabeoEntry, { kind: 'handoff' }>;

export interface LabeoChatDeps {
  readonly uow: Uow;
  readonly clock: Clock;
  readonly ids: IdFactory;
  readonly store: LabeoChatStore;
  readonly adapters: () => readonly AgentAdapter[];
  /** False when the agent is known not to be able to run (not installed, not signed in). Unknown = true. */
  readonly usable: (agentId: AgentId) => boolean;
  /**
   * Fresh per-turn check (re-probes an agent whose last known status was not ready): why it cannot run, or null.
   * Absent = derived from `usable`.
   */
  readonly unavailable?: (agentId: AgentId) => Promise<FallbackReason | null>;
  /** Tauri: Rust appends `labeo-chat.updated`. Absent: this process does, after the chat body is saved. */
  readonly rustRunStart?: RustRunStart;
  readonly onSaveError?: (message: string, error: unknown) => void;
  readonly taskView: {
    create(req: NewTaskRequest): Promise<Result<TaskId, unknown>>;
    followUp(taskId: TaskId, message: string, attachments?: readonly string[]): Promise<boolean>;
    get(taskId: TaskId): TaskDetail | null;
    /** Deletes an agent session: stops a live run first, then Labeo's records, run files and checkpoints (never project files). */
    remove(taskId: TaskId): Promise<boolean>;
    setModel(taskId: TaskId, model: string | null): Promise<boolean>;
    setEffort(taskId: TaskId, effort: string | null): Promise<boolean>;
  };
  readonly activity: { read(runId: RunId, afterSeq?: number): ActivityEntry[] };
  /** Answers an open decision (orchestrator.answer). Used when the user replies to an old-style question decision. */
  readonly answer?: (decisionId: DecisionId, answer: DecisionAnswer) => Promise<boolean>;
  /** Settings → Agents "Implementation agent" (saved id, or null): Auto's fallback when no preferred AI is connected. */
  readonly implementationAgent?: () => string | null | undefined;
  /** Scrubs secrets from a handoff note before it is given to an agent. Absent: the note is passed as written. */
  readonly redact?: (text: string) => string;
}

/** A handoff waiting for the user's reply: its agent asked a question (plain text, or an old question decision). */
interface Waiting { readonly handoff: Handoff; readonly question: string; readonly decision: AnyDecisionRequest | null }

export interface SendRequest {
  readonly chatId: string | null;
  readonly projectId: ProjectId;
  readonly text: string;
  readonly attachments: readonly string[];
  readonly attachmentNames: readonly string[];
  readonly agent: 'auto' | AgentId;
  /** The composer's model picks; remembered on the chat and used for this and later handoffs. */
  readonly models?: LabeoModelPicks | undefined;
  /** Sidebar paths the agent should edit in the project. The stored user message stays the typed text. */
  readonly files?: readonly string[] | undefined;
}

export type SendError = 'empty' | 'project-not-found' | 'chat-not-found';
/** Run states after which a run is over (its turn's timing is recorded). */
const ENDED_RUN: readonly RunState['status'][] = ['succeeded', 'failed', 'cancelled', 'interrupted'];
/** Run states during which a run may still edit files (used for the same-file warning). */
const LIVE_RUN: readonly RunState['status'][] = ['preparing', 'running', 'awaiting-input'];

/** Windows paths compare case-insensitively; separators are normalised. */
function fileKey(p: string): string { return p.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase(); }

/** Marks the context part of a reply follow-up (the child chat shows only the user's words before it). */
export const REPLY_CONTEXT = '---\nContext for this reply: you asked the user:';
const SUMMARY_ITEMS = 8;
const SUMMARY_MAX = 1500;
const SUMMARY_USER = 160;
const SUMMARY_REPLY = 200;
/** Recent lines sent with a handoff note: fewer lines, longer each, still capped. */
const RECENT_LIMITS = { lines: 6, max: 2_500, user: 300, reply: 400 };
/** How long Auto keeps routing around an agent after its run hit a usage limit or a missing sign-in. */
export const BLOCK_TTL_MS = 30 * 60_000;
/** Routes Auto made (the model's pick, or the only agent): only these turns are retried on another agent. */
const AUTO_ROUTES: readonly RouteBy[] = ['model', 'only-agent', 'implementation-agent', 'auto'];

/** A run failure the user has to fix outside the chat, or null for any other failure. */
export function blockOf(failure: Failure): HandoffBlock | null {
  if (failure.kind === 'auth-required') return 'not-signed-in';
  if (failure.kind === 'quota-exhausted' || failure.kind === 'rate-limited') return 'usage-limit';
  return null;
}

const EXPLAIN_BLOCK = /\n?[ \t]*(`{3,}|~{3,})[ \t]*labeo-explain\b[^\n]*\n([\s\S]*?)(?:\n[ \t]*\1[ \t]*(?=\n|$)|$)/;

export class LabeoChatService {
  /** Agents whose last run hit a usage limit or a missing sign-in (memory only; cleared by a later successful run). */
  private readonly blockedAgents = new Map<AgentId, { readonly reason: HandoffBlock; readonly until: number }>();
  /** Files each task's current run has edited (memory only; dropped when the run ends). */
  private readonly touched = new Map<TaskId, { readonly runId: RunId; readonly files: Set<string> }>();
  /** Same-file warnings already shown (pair of tasks + file), so a run that saves a file many times warns once. */
  private readonly warned = new Set<string>();

  constructor(private readonly d: LabeoChatDeps) {}

  // ---- queries -------------------------------------------------------------------------------------------------

  list(): LabeoChatSummary[] {
    const open = this.d.uow.transaction((tx) => tx.decisions.listOpen());
    return this.d.store.list().map((c) => {
      const kids = childIds(c).filter((id) => this.taskExists(id));
      const needsYou = open.some((x) => kids.includes(x.taskId)) || pendingChoice(c) || this.waiting(c) !== null;
      return { id: c.id, projectId: c.projectId, title: c.title, updatedAt: c.updatedAt, childTaskIds: kids, needsYou };
    }).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }

  get(chatId: string): LabeoChatView | null {
    const c = this.d.store.get(chatId);
    if (!c) return null;
    const adapters = new Map(this.d.adapters().map((a) => [a.id as string, a]));
    const nameOf = (id: AgentId) => adapters.get(id)?.displayName ?? id;
    const markOf = (id: AgentId) => adapters.get(id)?.mark ?? 'generic';
    const handoffs = c.entries.filter((e): e is Handoff => e.kind === 'handoff');
    const items: LabeoItemView[] = c.entries.map((e): LabeoItemView => {
      if (e.kind === 'user' || e.kind === 'notice') return e;
      if (e.kind === 'choice') return { ...e, optionViews: e.options.map((id) => ({ agentId: id, name: nameOf(id), mark: markOf(id) })) };
      const { questionDecision: _q, ranRun, ...state } = this.handoffState(e, handoffs);
      const fo = ranRun?.failedOverFrom;
      const ran = ranRun ? {
        agentId: ranRun.agentId, agentName: nameOf(ranRun.agentId), agentMark: markOf(ranRun.agentId), model: ranRun.model,
        ...(fo ? { failedOverFrom: { agentId: fo.agentId, agentName: nameOf(fo.agentId), reason: fo.reason } } : {}),
      } : null;
      return { ...e, agentName: nameOf(e.agentId), agentMark: markOf(e.agentId), ...state, ran };
    });
    return { id: c.id, projectId: c.projectId, title: c.title, items, models: c.models ?? {} };
  }

  // ---- commands ------------------------------------------------------------------------------------------------

  /**
   * Records the message and routes it. Resolves with the chat id at once; `done` settles when the handoff (or the
   * choice card) is recorded. Routing may take a model call, so the IPC handler does not wait for it.
   */
  async send(req: SendRequest): Promise<Result<{ readonly chatId: string; readonly done: Promise<void> }, SendError>> {
    const text = req.text.trim();
    if (!text) return { ok: false, error: 'empty' };
    const at = this.d.clock.now();
    let chat: LabeoChat;
    if (req.chatId) {
      const found = this.d.store.get(req.chatId);
      if (!found) return { ok: false, error: 'chat-not-found' };
      chat = found;
    } else {
      if (!this.d.uow.transaction((tx) => tx.projects.get(req.projectId))) return { ok: false, error: 'project-not-found' };
      chat = { id: this.d.ids.next<string>(), projectId: req.projectId, title: titleOf(text), createdAt: at, updatedAt: at, entries: [] };
    }
    if (req.models) chat = { ...chat, models: { ...(chat.models ?? {}), ...req.models } };
    const userEntry: LabeoEntry = { kind: 'user', id: this.d.ids.next<string>(), at, text, attachmentNames: req.attachmentNames.slice(0, 20) };
    const summary = this.summary(chat);
    await this.save({ ...chat, updatedAt: at, entries: [...chat.entries, userEntry] });
    const done = this.dispatch(chat.id, userEntry.id, text, req.attachments, req.agent, summary, req.files ?? []).catch(async () => {
      await this.append(chat.id, { kind: 'notice', id: this.d.ids.next<string>(), at: this.d.clock.now(), code: 'handoff-failed', agentId: null });
    });
    return { ok: true, value: { chatId: chat.id, done } };
  }

  // ---- same-file warning -------------------------------------------------------------------------------------------

  /**
   * A run reported the files it edited (live `files` activity). When another task's run in the same project is still
   * live and has edited one of the same files, both chats get a warning naming the file and the other chat, once per
   * pair and file. Agents write straight to the project folder, so this cannot block the write; it makes sure one
   * chat never overwrites another's work without the user knowing.
   */
  async filesTouched(taskId: TaskId, runId: RunId, paths: readonly string[]): Promise<void> {
    if (paths.length === 0) return;
    let mine = this.touched.get(taskId);
    if (!mine || mine.runId !== runId) { mine = { runId, files: new Set() }; this.touched.set(taskId, mine); }
    for (const p of paths) mine.files.add(fileKey(p));
    const self = this.d.uow.transaction((tx) => tx.tasks.get(taskId));
    if (!self) return;
    for (const [otherId, other] of [...this.touched]) {
      if (otherId === taskId) continue;
      const live = this.d.uow.transaction((tx) => {
        const t = tx.tasks.get(otherId);
        const r = tx.runs.get(other.runId);
        return { exists: t !== null, live: !!t && t.projectId === self.projectId && !!r && LIVE_RUN.includes(r.state.status) };
      });
      if (!live.exists) { this.touched.delete(otherId); continue; }
      if (!live.live) continue;
      for (const p of paths) {
        if (!other.files.has(fileKey(p))) continue;
        const key = `${[taskId, otherId].sort().join('|')}|${fileKey(p)}`;
        if (this.warned.has(key)) continue;
        this.warned.add(key);
        await this.warnSameFile(taskId, otherId, p);
      }
    }
  }

  private async warnSameFile(a: TaskId, b: TaskId, path: string): Promise<void> {
    const ca = this.chatOfTask(a);
    const cb = this.chatOfTask(b);
    const nameOf = (c: LabeoChat | null, id: TaskId) => c?.title ?? this.d.uow.transaction((tx) => tx.tasks.get(id)?.title) ?? '';
    const at = this.d.clock.now();
    for (const [c, other, otherId] of [[ca, cb, b], [cb, ca, a]] as const) {
      if (!c) continue;
      await this.append(c.id, { kind: 'notice', id: this.d.ids.next<string>(), at, code: 'same-file', agentId: null, path, other: nameOf(other, otherId) });
    }
  }

  /** The Labeo chat this task belongs to, or null when the task is not a chat handoff. */
  chatOfTask(taskId: TaskId): LabeoChat | null {
    return this.d.store.list().find((c) => c.entries.some((e) => e.kind === 'handoff' && e.childTaskId === taskId)) ?? null;
  }

  /** The user picked an agent on a choice card. Nothing is remembered for next time. */
  async choose(chatId: string, entryId: string, agentId: AgentId): Promise<boolean> {
    const c = this.d.store.get(chatId);
    const card = c?.entries.find((e): e is Extract<LabeoEntry, { kind: 'choice' }> => e.kind === 'choice' && e.id === entryId);
    if (!c || !card || card.resolved || !card.options.includes(agentId)) return false;
    await this.save({ ...c, updatedAt: this.d.clock.now(), entries: c.entries.map((e) => (e === card ? { ...card, resolved: { agentId } } : e)) });
    await this.handoff(chatId, card.userEntryId, card.text, card.attachments, agentId, '', 'choice', this.summary(c, card.userEntryId));
    return true;
  }

  /** Remembers the composer's model picks for this chat (merged per agent). */
  async setModels(chatId: string, models: LabeoModelPicks): Promise<boolean> {
    const c = this.d.store.get(chatId);
    if (!c) return false;
    await this.save({ ...c, models: { ...(c.models ?? {}), ...models } });
    return true;
  }

  async rename(chatId: string, title: string): Promise<boolean> {
    const c = this.d.store.get(chatId);
    const name = title.trim();
    if (!c || !name || name.length > 200) return false;
    await this.save({ ...c, title: name });
    return true;
  }

  /**
   * Deletes the Labeo chat with its messages and its agent sessions. Each session goes through the task view's delete,
   * which stops a live run first and removes Labeo's own records, run files and checkpoint refs; project files, the
   * user's branch, index, HEAD and commits are never touched. Returns the removed session ids (the caller clears their
   * approvals and notifications), or null when nothing was found or a session could not be stopped (the chat stays).
   */
  async remove(chatId: string): Promise<TaskId[] | null> {
    const c = this.d.store.get(chatId);
    if (!c) return null;
    const sessions = [...new Set(c.entries.flatMap((e) => (e.kind === 'handoff' ? [e.childTaskId] : [])))];
    const removed: TaskId[] = [];
    for (const id of sessions) {
      this.touched.delete(id);
      if (!this.d.taskView.get(id)) { removed.push(id); continue; } // already deleted on its own
      if (!(await this.d.taskView.remove(id))) return null;
      removed.push(id);
    }
    this.d.store.remove(chatId);
    await this.chatEvent(chatId);
    return removed;
  }

  /**
   * A child run ended (outbox `run.transitioned`). A success clears the agent's block. A usage-limit or not-signed-in
   * failure blocks the agent for Auto for a while and, when Auto picked that agent for the turn, sends the same message
   * to another agent that can run, with the usual fallback note on the new turn. Never retries a turn twice.
   */
  async runEnded(taskId: TaskId, runId: RunId, to: RunState): Promise<void> {
    const run = this.d.uow.transaction((tx) => tx.runs.get(runId));
    if (!LIVE_RUN.includes(to.status) && this.touched.get(taskId)?.runId === runId) this.touched.delete(taskId);
    if (!run) return;
    if (ENDED_RUN.includes(to.status)) await this.recordTiming(taskId, runId, to.since);
    if (to.status === 'succeeded') { this.blockedAgents.delete(run.agentId); return; }
    if (to.status !== 'failed') return;
    const reason = blockOf(to.failure);
    if (!reason) return;
    // Timed from the failure itself: an event replayed after a restart must not block the agent anew.
    this.blockedAgents.set(run.agentId, { reason, until: Date.parse(to.since) + BLOCK_TTL_MS });
    for (const c of this.d.store.list()) {
      const all = c.entries.filter((e): e is Handoff => e.kind === 'handoff');
      const h = [...all].reverse().find((e) => e.childTaskId === taskId);
      if (!h || h.agentId !== run.agentId || h.fallback || !AUTO_ROUTES.includes(h.by)) continue;
      const task = this.d.uow.transaction((tx) => tx.tasks.get(taskId));
      if (!task || !this.runsOf(h, all, task).runIds.includes(runId)) continue;
      if (all.some((e) => e.userEntryId === h.userEntryId && e.id !== h.id)) continue; // already retried
      const user = c.entries.find((e): e is Extract<LabeoEntry, { kind: 'user' }> => e.kind === 'user' && e.id === h.userEntryId);
      if (!user) continue;
      let other: AgentId | null = null;
      for (const r of this.routeAgents()) {
        if (r.agentId !== h.agentId && !(await this.unavailable(r.agentId).catch(() => 'not-ready' as const))) { other = r.agentId; break; }
      }
      if (!other) continue; // the failed turn already says why, with its button
      // Staged attachments were handed to the first agent's run; the retry carries the text only.
      await this.handoff(c.id, h.userEntryId, user.text, [], other, h.reason, h.by, this.summary(c, h.userEntryId), { from: h.agentId, reason });
    }
  }

  /**
   * Startup fold-in. Before the chat hierarchy was removed, the user could write in a routed child chat directly; those
   * turns are not in the Labeo chat yet. For each session of each chat, every follow-up run the user started there gets a
   * user entry and a turn ('direct') in the Labeo chat, placed in time order. Nothing is deleted: the session keeps all
   * its runs and messages. Idempotent: a run that already starts a turn is skipped. Returns the number of turns added.
   */
  async foldSessions(): Promise<number> {
    let added = 0;
    const pending: Promise<void>[] = [];
    for (const c of this.d.store.list()) {
      const all = c.entries.filter((e): e is Handoff => e.kind === 'handoff');
      const fresh: LabeoEntry[] = [];
      for (const taskId of new Set(all.map((h) => h.childTaskId))) {
        const data = this.d.uow.transaction((tx) => {
          const task = tx.tasks.get(taskId);
          return task ? { task, runs: task.runIds.map((id) => tx.runs.get(id)) } : null;
        });
        if (!data) continue;
        const mine = all.filter((h) => h.childTaskId === taskId);
        const covered = new Set(mine.map((h) => h.runIndex));
        const first = Math.min(...mine.map((h) => h.runIndex));
        data.task.runIds.forEach((runId, i) => {
          if (i <= first || covered.has(i)) return;
          const run = data.runs[i];
          if (!run || run.purpose !== 'follow-up') return; // retries / recoveries / answers belong to the turn before
          const said = this.d.activity.read(runId).find((a) => a.kind === 'message' && a.source === 'user');
          if (!said || !said.text.trim()) return;
          const userEntryId = this.d.ids.next<string>();
          fresh.push(
            { kind: 'user', id: userEntryId, at: said.at, text: said.text.trim(), attachmentNames: (said.attachments ?? []).map((x) => x.name).slice(0, 20) },
            { kind: 'handoff', id: this.d.ids.next<string>(), at: said.at, userEntryId, agentId: data.task.agentId, reason: '', by: 'direct', childTaskId: taskId, runIndex: i, reused: true, model: run.startedWith.model },
          );
        });
      }
      if (fresh.length === 0) continue;
      const entries = mergeByTime(c.entries, fresh);
      const updatedAt = entries.reduce((a, e) => (e.at > a ? e.at : a), c.updatedAt);
      pending.push(this.save({ ...c, updatedAt, entries }));
      added += fresh.length / 2;
    }
    await Promise.all(pending);
    return added;
  }

  // ---- internals -----------------------------------------------------------------------------------------------

  /**
   * Every agent, not only the ones the cached status calls usable: a stale "not ready" must not take an agent out of
   * Auto for good. Whether the picked agent can run is checked per turn (`unavailable`), with a visible fallback.
   */
  private routeAgents(): RouteAgent[] {
    return this.d.adapters().map((a) => ({ agentId: a.id, mentions: a.mentions ?? [] }));
  }

  /**
   * A run of a turn ended: stores how fast the reply came on that turn (send → first streamed chunk, send → end), all
   * from main's own clock. A later run of the same turn (retry, answer) updates it. Best effort: never throws.
   */
  private async recordTiming(taskId: TaskId, runId: RunId, endedAt: string): Promise<void> {
    for (const c of this.d.store.list()) {
      const all = c.entries.filter((e): e is Handoff => e.kind === 'handoff');
      const task = this.d.uow.transaction((tx) => tx.tasks.get(taskId));
      if (!task) return;
      const h = [...all].reverse().find((e) => e.childTaskId === taskId && this.runsOf(e, all, task).runIds.includes(runId));
      if (!h) continue;
      const user = c.entries.find((e) => e.kind === 'user' && e.id === h.userEntryId);
      const sent = Date.parse(user?.at ?? h.at);
      let first: number | null = null;
      for (const r of this.runsOf(h, all, task).runIds) {
        const chunk = this.d.activity.read(r).find((a) => a.kind === 'message' && a.source === 'agent-stream' && a.text.length > 0);
        if (chunk) { first = Date.parse(chunk.at); break; }
      }
      const timing: ReplyTiming = { firstTokenMs: first === null ? null : Math.max(0, first - sent), totalMs: Math.max(0, Date.parse(endedAt) - sent) };
      if (!Number.isFinite(timing.totalMs)) return;
      await this.save({ ...c, entries: c.entries.map((e) => (e === h ? { ...h, timing } : e)) });
      return;
    }
  }

  private unavailable(agentId: AgentId): Promise<FallbackReason | null> {
    const b = this.blockedAgents.get(agentId);
    if (b && b.until > Date.parse(this.d.clock.now())) return Promise.resolve(b.reason);
    if (b) this.blockedAgents.delete(agentId);
    return this.d.unavailable ? this.d.unavailable(agentId) : Promise.resolve(this.d.usable(agentId) ? null : 'not-ready');
  }

  private async dispatch(chatId: string, userEntryId: string, text: string, attachments: readonly string[], agent: 'auto' | AgentId, summary: string, files: readonly string[]): Promise<void> {
    const agents = this.routeAgents();
    // A reply: an agent asked a question and waits. With Auto or the picker on that agent, the next message goes to
    // that thread. "@claude" / "@cursor" or a different pick still wins.
    const c = this.d.store.get(chatId);
    const w = c ? this.waiting(c) : null;
    if (w && !parseMention(text, agents) && (agent === 'auto' || agent === w.handoff.agentId)) {
      await this.reply(chatId, userEntryId, text, attachments, w);
      return;
    }
    const previousAgent = c ? [...c.entries].reverse().find((e): e is Handoff => e.kind === 'handoff')?.agentId ?? null : null;
    const available: AgentId[] = [];
    for (const a of agents) if (!(await this.unavailable(a.agentId).catch(() => 'not-ready' as const))) available.push(a.agentId);
    const r = await route({
      text, override: agent, agents, defaultAgent: this.d.implementationAgent?.() ?? null,
      previousAgent, available,
      unavailable: (id) => this.unavailable(id),
    });
    if (r.kind === 'none') {
      await this.append(chatId, { kind: 'notice', id: this.d.ids.next<string>(), at: this.d.clock.now(), code: 'no-agent', agentId: null });
      return;
    }
    await this.handoff(chatId, userEntryId, withTargetFiles(r.text, files), attachments, r.agentId, '', r.by, summary, r.fallback);
  }

  /** Creates the child chat for this agent, or continues the one this Labeo chat already has with it. */
  private async handoff(chatId: string, userEntryId: string, text: string, attachments: readonly string[], agentId: AgentId, reason: string, by: RouteBy, summary: string, fallback?: Handoff['fallback']): Promise<void> {
    const fb = fallback ? { fallback } : {};
    const c = this.d.store.get(chatId);
    if (!c) return;
    const lastTurn = [...c.entries].reverse().find((e): e is Handoff => e.kind === 'handoff');
    const handed = lastTurn && lastTurn.agentId !== agentId ? { handedFrom: lastTurn.agentId } : {};
    const previous = [...c.entries].reverse().find((e): e is Handoff => e.kind === 'handoff' && e.agentId === agentId && this.taskExists(e.childTaskId));
    const previousChild = previous ? this.d.taskView.get(previous.childTaskId) : null;
    const continuing = !!(previous && previousChild && previousChild.task.state.status !== 'cancelled');
    // The note and the recent lines are capped, and the user's own words stay in front, so create and follow-up
    // still receive one instruction of the same shape as before.
    const context = this.contextFor(c, userEntryId, agentId, summary, continuing);
    const message = context ? `${text}\n\n---\nContext from the Labeo chat so far (for reference):\n${context}` : text;
    const at = this.d.clock.now();
    // A model pick applies only while that model is selected (the chip / menu named this agent). Auto, @mentions and
    // choice cards run with routing's model: Claude's tier model, Cursor's default. Picks remembered from an earlier
    // manual turn never leak into an Auto turn.
    const manual = by === 'chip';
    const pick = manual ? c.models?.[agentId] : undefined;
    const model = pick ? { model: pick.model } : {};
    if (previous && continuing && previousChild) {
      const child = previousChild;
      if (!child.controls.followUp) {
        await this.append(chatId, { kind: 'notice', id: this.d.ids.next<string>(), at, code: 'busy', agentId });
        return;
      }
      const runIndex = child.task.runIds.length;
      // The chat's pick applies from this turn on, like a pick in the child's own composer.
      // Not manual: clear a model left on the session by an earlier manual turn, so routing decides again.
      const want: LabeoModelPick = pick ?? { model: null, effort: null };
      if ((child.task.model ?? null) !== want.model) await this.d.taskView.setModel(previous.childTaskId, want.model);
      if ((child.task.effort ?? null) !== want.effort) await this.d.taskView.setEffort(previous.childTaskId, want.effort);
      if (!(await this.d.taskView.followUp(previous.childTaskId, message, attachments))) {
        await this.append(chatId, { kind: 'notice', id: this.d.ids.next<string>(), at, code: 'handoff-failed', agentId });
        return;
      }
      await this.append(chatId, { kind: 'handoff', id: this.d.ids.next<string>(), at, userEntryId, agentId, reason, by, childTaskId: previous.childTaskId, runIndex, reused: true, ...model, ...fb, ...handed });
      return;
    }
    const created = await this.d.taskView.create({
      projectId: c.projectId, agentId, title: titleOf(text, 40), instruction: message, ruleSetIds: [], start: true,
      ...(pick ? { model: pick.model, effort: pick.effort } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
    });
    if (!created.ok) {
      await this.append(chatId, { kind: 'notice', id: this.d.ids.next<string>(), at, code: 'handoff-failed', agentId });
      return;
    }
    await this.append(chatId, { kind: 'handoff', id: this.d.ids.next<string>(), at, userEntryId, agentId, reason, by, childTaskId: created.value, runIndex: 0, reused: false, ...model, ...fb, ...handed });
  }

  /** Sends the user's reply to the waiting thread and resumes it, with the original question as context. */
  private async reply(chatId: string, userEntryId: string, text: string, attachments: readonly string[], w: Waiting): Promise<void> {
    const h = w.handoff;
    const at = this.d.clock.now();
    const child = this.d.taskView.get(h.childTaskId);
    if (!child) { await this.append(chatId, { kind: 'notice', id: this.d.ids.next<string>(), at, code: 'handoff-failed', agentId: h.agentId }); return; }
    const runIndex = child.task.runIds.length;
    const entry = (): LabeoEntry => ({ kind: 'handoff', id: this.d.ids.next<string>(), at, userEntryId, agentId: h.agentId, reason: '', by: 'reply', childTaskId: h.childTaskId, runIndex, reused: true, ...(h.model ? { model: h.model } : {}) });
    if (w.decision && this.d.answer) {
      // Old-style question decision: the answer resumes the same agent session with "You asked … / The user answered …".
      const live = w.decision.origin.kind === 'labeo-mcp';
      if (await this.d.answer(w.decision.id, { kind: 'question', text })) {
        // A live (blocked) tool call continues inside the current run, so the existing handoff keeps showing it.
        if (!live) await this.append(chatId, entry());
        return;
      }
    }
    if (!child.controls.followUp || !(await this.d.taskView.followUp(h.childTaskId, replyMessage(w.question, text), attachments))) {
      await this.append(chatId, { kind: 'notice', id: this.d.ids.next<string>(), at, code: child.controls.followUp ? 'handoff-failed' : 'busy', agentId: h.agentId });
      return;
    }
    await this.append(chatId, entry());
  }

  /** The latest handoff, when its agent is waiting for the user's reply. */
  private waiting(c: LabeoChat): Waiting | null {
    const all = c.entries.filter((e): e is Handoff => e.kind === 'handoff');
    const last = all.at(-1);
    if (!last) return null;
    const s = this.handoffState(last, all);
    return s.status === 'waiting' && s.question ? { handoff: last, question: s.question, decision: s.questionDecision } : null;
  }

  private async append(chatId: string, entry: LabeoEntry): Promise<void> {
    const c = this.d.store.get(chatId);
    if (c) await this.save({ ...c, updatedAt: entry.at, entries: [...c.entries, entry] });
  }

  private save(chat: LabeoChat): Promise<void> {
    this.d.store.put(chat);
    return this.chatEvent(chat.id);
  }

  private async chatEvent(chatId: string): Promise<void> {
    if (this.d.rustRunStart) {
      rustWrote(await this.d.rustRunStart.chatUpdated(chatId), this.d.onSaveError);
      return;
    }
    await this.d.uow.write((tx) => { tx.appendEvent({ type: 'labeo-chat.updated', chatId }); });
  }

  private taskExists(id: TaskId): boolean { return this.d.uow.transaction((tx) => tx.tasks.get(id) !== null); }

  /** This handoff's runs: from its run index up to the next handoff to the same child. */
  private runsOf(h: Handoff, all: readonly Handoff[], task: Task): { runIds: readonly RunId[]; latest: boolean } {
    const later = all.filter((x) => x.childTaskId === h.childTaskId && x.runIndex > h.runIndex).sort((a, b) => a.runIndex - b.runIndex)[0];
    return { runIds: task.runIds.slice(h.runIndex, later ? later.runIndex : undefined), latest: !later };
  }

  private handoffState(h: Handoff, all: readonly Handoff[]): { childTitle: string; childExists: boolean; status: HandoffStatus; answer: string | null; explain: ExplainCard | null; decisions: readonly AnyDecisionRequest[]; question: string | null; questionDecision: AnyDecisionRequest | null; blocked: HandoffBlock | null; ranRun: { agentId: AgentId; model: string | null; failedOverFrom?: Run['failedOverFrom'] } | null } {
    const data = this.d.uow.transaction((tx) => {
      const task = tx.tasks.get(h.childTaskId);
      if (!task) return null;
      return { task, decisions: tx.decisions.listOpen().filter((x) => x.taskId === h.childTaskId), runs: task.runIds.map((id) => tx.runs.get(id)) };
    });
    if (!data) return { childTitle: '', childExists: false, status: 'failed', answer: null, explain: null, decisions: [], question: null, questionDecision: null, blocked: null, ranRun: null };
    const { task } = data;
    const { runIds, latest } = this.runsOf(h, all, task);
    let reply: string | null = null;
    // Streamed chunks of a run (adjacent seqs) are one reply block; the answer is the last block with real text, so a
    // trailing delta such as "。" is never taken as the whole answer.
    for (const r of runIds) {
      let block = ''; let lastSeq = -2;
      for (const e of this.d.activity.read(r)) {
        if (e.kind === 'message' && e.source === 'agent-stream') {
          block = e.seq === lastSeq + 1 ? block + e.text : e.text;
          lastSeq = e.seq;
          if (hasWords(block)) reply = block;
        } else lastSeq = -2;
      }
    }
    const split = splitExplain(reply);
    const explain = split.explain;
    // Old fenced decision blocks are shown as a plain text question (backward compatibility).
    const legacy = split.answer ? replaceDecisionBlock(split.answer) : { text: null, asked: false };
    const answer = legacy.text;
    let status: HandoffStatus;
    if (latest) status = statusOfTask(task.state.status);
    else {
      const last = data.runs.find((r) => r?.id === runIds.at(-1));
      status = last && (last.state.status === 'failed' || last.state.status === 'cancelled' || last.state.status === 'interrupted') ? 'failed' : 'done';
    }
    const open = latest ? data.decisions : [];
    const questionDecision = open.find(isQuestionDecision) ?? null;
    let question: string | null = null;
    if (questionDecision) {
      // An old-style question decision: the question is a normal message, the reply comes from the composer.
      status = 'waiting';
      question = decisionQuestionText(questionDecision);
    } else if (latest && status === 'done' && answer && (legacy.asked || endsWithQuestion(answer))) {
      // The agent ended its turn with a plain text question: it waits for the user's reply.
      status = 'waiting';
      question = answer;
    }
    const lastRun = data.runs.find((r) => r?.id === runIds.at(-1));
    const blocked = status === 'failed' && lastRun?.state.status === 'failed' ? blockOf(lastRun.state.failure) : null;
    const ranRun = lastRun ? { agentId: lastRun.agentId, model: lastRun.startedWith.model, ...(lastRun.failedOverFrom ? { failedOverFrom: lastRun.failedOverFrom } : {}) } : null;
    return { childTitle: task.title, childExists: true, status, answer, explain, decisions: open.filter((x) => !isQuestionDecision(x)), question, questionDecision, blocked, ranRun };
  }

  /**
   * A short text summary of the chat so far (before `beforeEntryId`, or all of it), for the agent's context.
   * With no limits: the last 8 lines, user text to 160, replies to 200, 1,500 overall.
   */
  summary(chat: LabeoChat, beforeEntryId?: string, limits?: { readonly lines: number; readonly max: number; readonly user: number; readonly reply: number }): string {
    const linesN = limits?.lines ?? SUMMARY_ITEMS;
    const max = limits?.max ?? SUMMARY_MAX;
    const userN = limits?.user ?? SUMMARY_USER;
    const replyN = limits?.reply ?? SUMMARY_REPLY;
    const cut = beforeEntryId ? chat.entries.findIndex((e) => e.id === beforeEntryId) : -1;
    const entries = cut >= 0 ? chat.entries.slice(0, cut) : chat.entries;
    const names = new Map(this.d.adapters().map((a) => [a.id as string, a.displayName]));
    const all = entries.filter((e): e is Handoff => e.kind === 'handoff');
    const lines: string[] = [];
    for (const e of entries) {
      if (e.kind === 'user') lines.push(`You: ${clip(e.text, userN)}`);
      else if (e.kind === 'handoff') {
        const task = this.d.uow.transaction((tx) => tx.tasks.get(e.childTaskId));
        let reply: string | null = null;
        if (task) for (const r of this.runsOf(e, all, task).runIds) for (const a of this.d.activity.read(r)) if (a.kind === 'message' && a.source === 'agent-stream') reply = a.text;
        const answer = splitExplain(reply).answer;
        lines.push(`${names.get(e.agentId) ?? e.agentId}: ${answer ? clip(answer, replyN) : '(working on it)'}`);
      }
    }
    let out = lines.slice(-linesN).join('\n');
    if (out.length > max) out = out.slice(out.length - max);
    return out;
  }

  /**
   * Context after the user's words. The ordinary summary when this AI is continuing its own session.
   * A handoff note plus a longer recent excerpt when the turn is moving over from another AI, or this AI has no session left.
   * Entries at and after `userEntryId` are left out, so an automatic retry does not describe the turn that just failed.
   */
  private contextFor(c: LabeoChat, userEntryId: string, agentId: AgentId, summary: string, continuing: boolean): string {
    const cut = c.entries.findIndex((e) => e.id === userEntryId);
    const prior = cut >= 0 ? c.entries.slice(0, cut) : c.entries;
    const handoffs = prior.filter((e): e is Handoff => e.kind === 'handoff' && e.userEntryId !== userEntryId);
    const last = handoffs.at(-1);
    if (handoffs.length === 0 || (continuing && last?.agentId === agentId)) return summary;
    const body = [
      'This chat was worked on by another AI before you. Continue from this handoff note.',
      buildHandoffNote(this.noteInput(c, prior, userEntryId)),
      'Recent messages:',
      this.summary(c, userEntryId, RECENT_LIMITS),
    ].join('\n');
    return (this.d.redact ?? ((s: string) => s))(body);
  }

  /** Turns before this user message: explain card, reply, and files of a succeeded run that changed something. */
  private noteInput(c: LabeoChat, prior: readonly LabeoEntry[], userEntryId: string): { firstUser: string; turns: HandoffNoteTurn[] } {
    const names = new Map(this.d.adapters().map((a) => [a.id as string, a.displayName]));
    const all = c.entries.filter((e): e is Handoff => e.kind === 'handoff');
    const first = prior.find((e): e is Extract<LabeoEntry, { kind: 'user' }> => e.kind === 'user');
    const turns = prior.filter((e): e is Handoff => e.kind === 'handoff' && e.userEntryId !== userEntryId).map((h): HandoffNoteTurn => {
      const user = prior.find((e): e is Extract<LabeoEntry, { kind: 'user' }> => e.kind === 'user' && e.id === h.userEntryId);
      const state = this.handoffState(h, all);
      return {
        userText: user?.text ?? '',
        agentName: names.get(h.agentId) ?? h.agentId,
        explain: state.explain,
        reply: state.answer ?? '',
        files: this.filesOf(h, all),
        ended: state.status,
      };
    });
    return { firstUser: first?.text ?? '', turns };
  }

  /** Paths the handoff's last run changed, or none when the run or its ChangeSet is missing. A rename counts as its new path. */
  private filesOf(h: Handoff, all: readonly Handoff[]): string[] {
    return this.d.uow.transaction((tx) => {
      const task = tx.tasks.get(h.childTaskId);
      if (!task) return [];
      const lastId = this.runsOf(h, all, task).runIds.at(-1);
      if (!lastId) return [];
      const run = tx.runs.get(lastId);
      const st = run?.state;
      if (!st || st.status !== 'succeeded' || st.result.kind !== 'changes') return [];
      const cs = tx.changeSets.get(st.result.changeSetId);
      if (!cs) return [];
      return cs.files.map((f) => (f.kind === 'renamed' ? f.to : f.path));
    });
  }
}

/**
 * Inserts `fresh` (pairs of user entry + turn, in run order) into `entries` by time. Existing entries keep their order;
 * a new pair goes after the last existing entry that is not later than it.
 */
export function mergeByTime(entries: readonly LabeoEntry[], fresh: readonly LabeoEntry[]): LabeoEntry[] {
  const out = [...entries];
  for (let k = 0; k < fresh.length; k += 2) {
    const pair = fresh.slice(k, k + 2);
    const at = pair[0]!.at;
    let pos = out.length;
    while (pos > 0 && out[pos - 1]!.at > at) pos--;
    out.splice(pos, 0, ...pair);
  }
  return out;
}

function childIds(c: LabeoChat): TaskId[] {
  const seen: TaskId[] = [];
  for (const e of [...c.entries].reverse()) if (e.kind === 'handoff' && !seen.includes(e.childTaskId)) seen.push(e.childTaskId);
  return seen;
}

/** The follow-up a waiting thread gets: the user's reply first, then the question it answers as context. */
export function replyMessage(question: string, reply: string): string {
  const quoted = question.split(/\r?\n/).map((l) => `> ${l}`).join('\n');
  return `${reply}\n\n${REPLY_CONTEXT}\n${quoted}\n`
    + 'If this answers your question, continue with it. If it is a different question or request, handle that first, then ask your original question again if it is still relevant.';
}

function pendingChoice(c: LabeoChat): boolean { return c.entries.some((e) => e.kind === 'choice' && e.resolved === null); }

function statusOfTask(s: Task['state']['status']): HandoffStatus {
  switch (s) {
    case 'needs-decision': case 'interrupted': return 'waiting';
    case 'review': case 'done': return 'done';
    case 'failed': case 'cancelled': return 'failed';
    default: return 'running'; // draft, proposed, queued, running
  }
}

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

function titleOf(text: string, n = 80): string {
  const line = text.trim().split(/\r?\n/)[0] ?? '';
  return line.slice(0, n) || 'Labeo';
}

/** Splits an agent reply into the text and its `labeo-explain` card (when the block parses). */
/** True when the text has a letter or digit (not empty, not only punctuation such as "。"). */
export function hasWords(text: string): boolean { return /[\p{L}\p{N}]/u.test(text); }

export function splitExplain(reply: string | null): { answer: string | null; explain: ExplainCard | null } {
  if (!reply) return { answer: null, explain: null };
  const m = EXPLAIN_BLOCK.exec(reply);
  if (!m) return { answer: reply.trim() || null, explain: null };
  const answer = reply.replace(EXPLAIN_BLOCK, '').trim() || null;
  try {
    const o = JSON.parse(m[2] ?? '') as { what?: unknown; why?: unknown; steps?: unknown; watchOut?: unknown };
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const steps = Array.isArray(o.steps) ? o.steps.map((s) => (typeof s === 'string' ? s : str((s as { label?: unknown })?.label))).filter((s): s is string => !!s).slice(0, 8) : [];
    const what = str(o.what);
    return { answer, explain: what ? { what, why: str(o.why), steps, watchOut: str(o.watchOut) } : null };
  } catch {
    return { answer, explain: null };
  }
}
