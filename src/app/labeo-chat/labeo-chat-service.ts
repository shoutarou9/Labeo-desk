// The Labeo chat (manager chat): the user writes here, Labeo routes each message to an agent by the user's role
// descriptions (router.ts), and the turn runs in this chat. The run itself happens in the chat's agent session (a Task
// created or reused through TaskViewService so the same run/worker code runs it); a session is never a separate chat in
// the UI. Its status, answer and open decisions show here, with the agent and model that ran each reply.
import { implementationAgent } from '../../shared/routing/implementation-agent';
import type { AgentAdapter } from '../../core/types/adapter';
import type { AnyDecisionRequest, DecisionAnswer } from '../../core/types/decision';
import { decisionQuestionText, endsWithQuestion, isQuestionDecision, replaceDecisionBlock } from '../../core/policy/question-text';
import type { ActivityEntry } from '../../core/types/events';
import type {
  AgentRoleView, ExplainCard, FallbackReason, HandoffBlock, HandoffStatus, LabeoChat, LabeoModelPick, LabeoModelPicks, LabeoChatSummary, LabeoChatView, LabeoEntry, LabeoItemView, RouteBy, Teammate,
} from '../../core/types/labeo-chat';
import { TEAMMATE_NAME_MAX, TEAMMATE_ROLE_MAX } from '../../core/policy/teammate-role';
import type { AgentRoleStore, Clock, IdFactory, LabeoChatStore } from '../../core/types/ports';
import type { AgentId, DecisionId, ProjectId, Result, RunId, TaskId } from '../../core/types/primitives';
import type { NewTaskRequest, TaskDetail } from '../../core/types/task-view';
import type { Failure, Run, RunState, Task } from '../../core/types/task';
import type { Uow } from '../orchestrator/run-orchestrator';
import { parseMention, route, type RouteRole } from './router';

type Handoff = Extract<LabeoEntry, { kind: 'handoff' }>;

export interface LabeoChatDeps {
  readonly uow: Uow;
  readonly clock: Clock;
  readonly ids: IdFactory;
  readonly store: LabeoChatStore;
  readonly roles: AgentRoleStore;
  readonly adapters: () => readonly AgentAdapter[];
  /** False when the agent is known not to be able to run (not installed, not signed in). Unknown = true. */
  readonly usable: (agentId: AgentId) => boolean;
  /**
   * Fresh per-turn check (re-probes an agent whose last known status was not ready): why it cannot run, or null.
   * Absent = derived from `usable`.
   */
  readonly unavailable?: (agentId: AgentId) => Promise<FallbackReason | null>;
  readonly taskView: {
    create(req: NewTaskRequest): Result<TaskId, unknown>;
    followUp(taskId: TaskId, message: string, attachments?: readonly string[]): boolean;
    get(taskId: TaskId): TaskDetail | null;
    setModel(taskId: TaskId, model: string | null): boolean;
    setEffort(taskId: TaskId, effort: string | null): boolean;
  };
  readonly activity: { read(runId: RunId, afterSeq?: number): ActivityEntry[] };
  /** The routing model call through an agent that offers `ask` (orchestrator.ask). */
  readonly ask: (agentId: AgentId, prompt: string) => Promise<string | null>;
  /** Answers an open decision (orchestrator.answer). Used when the user replies to an old-style question decision. */
  readonly answer?: (decisionId: DecisionId, answer: DecisionAnswer) => Promise<boolean>;
  /** Settings → Agents "Implementation agent" (saved id, or null). Auto sends a turn there when routing is unsure. */
  readonly implementationAgent?: () => string | null | undefined;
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
}

export type SendError = 'empty' | 'project-not-found' | 'chat-not-found';
/** Each failure has its own code, so the dialog never shows one problem as another. */
export type TeammateError = 'name-missing' | 'name-too-long' | 'role-too-long' | 'project-not-found' | 'chat-not-found';

/**
 * Trims and checks a teammate's name (required) and role description (optional), within their length limits. A
 * missing, empty or whitespace-only role is saved as "no role" (an empty string).
 */
export function cleanTeammate(name: string, role: string | null | undefined): Teammate | TeammateError {
  const n = name.replace(/\s+/g, ' ').trim();
  const r = (role ?? '').trim();
  if (!n) return 'name-missing';
  if (n.length > TEAMMATE_NAME_MAX) return 'name-too-long';
  if (r.length > TEAMMATE_ROLE_MAX) return 'role-too-long';
  return { name: n, role: r };
}

/** Run states during which a run may still edit files (used for the same-file warning). */
const LIVE_RUN: readonly RunState['status'][] = ['preparing', 'running', 'awaiting-input'];

/** Windows paths compare case-insensitively; separators are normalised. */
function fileKey(p: string): string { return p.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase(); }

/** Marks the context part of a reply follow-up (the child chat shows only the user's words before it). */
export const REPLY_CONTEXT = '---\nContext for this reply: you asked the user:';
const SUMMARY_ITEMS = 8;
const SUMMARY_MAX = 1500;
/** How long Auto keeps routing around an agent after its run hit a usage limit or a missing sign-in. */
export const BLOCK_TTL_MS = 30 * 60_000;
/** Routes Auto made (the model's pick, or the only agent): only these turns are retried on another agent. */
const AUTO_ROUTES: readonly RouteBy[] = ['model', 'only-agent', 'implementation-agent'];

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

  // ---- roles ---------------------------------------------------------------------------------------------------

  roles(): AgentRoleView[] {
    const custom = this.d.roles.all();
    return this.d.adapters().map((a) => {
      const defaultRole = a.defaultRole ?? '';
      const mine = custom[a.id];
      return { agentId: a.id, displayName: a.displayName, mark: a.mark, role: mine ?? defaultRole, defaultRole, defaultRoleKey: a.defaultRoleKey, custom: mine !== undefined, mentions: a.mentions ?? [] };
    });
  }

  /** `role: null` (or blank) goes back to the default. */
  setRole(agentId: AgentId, role: string | null): boolean {
    if (!this.d.adapters().some((a) => a.id === agentId)) return false;
    this.d.roles.set(agentId, role);
    return true;
  }

  // ---- queries -------------------------------------------------------------------------------------------------

  list(): LabeoChatSummary[] {
    const open = this.d.uow.transaction((tx) => tx.decisions.listOpen());
    return this.d.store.list().map((c) => {
      const kids = childIds(c).filter((id) => this.taskExists(id));
      const needsYou = open.some((x) => kids.includes(x.taskId)) || pendingChoice(c) || this.waiting(c) !== null;
      return { id: c.id, projectId: c.projectId, title: c.title, updatedAt: c.updatedAt, childTaskIds: kids, needsYou, ...(c.teammate ? { teammate: c.teammate } : {}) };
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
    return { id: c.id, projectId: c.projectId, title: c.title, items, models: c.models ?? {}, ...(c.teammate ? { teammate: c.teammate } : {}) };
  }

  // ---- commands ------------------------------------------------------------------------------------------------

  /**
   * Records the message and routes it. Resolves with the chat id at once; `done` settles when the handoff (or the
   * choice card) is recorded. Routing may take a model call, so the IPC handler does not wait for it.
   */
  send(req: SendRequest): Result<{ readonly chatId: string; readonly done: Promise<void> }, SendError> {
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
    this.save({ ...chat, updatedAt: at, entries: [...chat.entries, userEntry] });
    const done = this.dispatch(chat.id, userEntry.id, text, req.attachments, req.agent, summary).catch(() => {
      this.append(chat.id, { kind: 'notice', id: this.d.ids.next<string>(), at: this.d.clock.now(), code: 'handoff-failed', agentId: null });
    });
    return { ok: true, value: { chatId: chat.id, done } };
  }

  // ---- teammates ---------------------------------------------------------------------------------------------------

  /** A new teammate: an empty chat in the project with the user's name and role description. */
  createTeammate(projectId: ProjectId, name: string, role?: string | null): Result<string, TeammateError> {
    const tm = cleanTeammate(name, role);
    if (typeof tm === 'string') return { ok: false, error: tm };
    if (!this.d.uow.transaction((tx) => tx.projects.get(projectId))) return { ok: false, error: 'project-not-found' };
    const at = this.d.clock.now();
    const chat: LabeoChat = { id: this.d.ids.next<string>(), projectId, title: tm.name, createdAt: at, updatedAt: at, entries: [], teammate: tm };
    this.save(chat);
    return { ok: true, value: chat.id };
  }

  /**
   * Renames a teammate and / or changes its role. The new role applies from the next turn: the teammate's agent
   * sessions carry it, so they are updated too.
   */
  updateTeammate(chatId: string, name: string, role?: string | null): Result<true, TeammateError> {
    const c = this.d.store.get(chatId);
    if (!c?.teammate) return { ok: false, error: 'chat-not-found' };
    const tm = cleanTeammate(name, role);
    if (typeof tm === 'string') return { ok: false, error: tm };
    this.save({ ...c, title: tm.name, teammate: tm });
    for (const id of childIds(c)) {
      this.d.uow.transaction((tx) => {
        const task = tx.tasks.get(id);
        if (task && (task.teammate?.name !== tm.name || task.teammate?.role !== tm.role)) tx.tasks.put({ ...task, teammate: tm }, tx.tasks.revisionOf(id));
      });
    }
    return { ok: true, value: true };
  }

  // ---- same-file warning -------------------------------------------------------------------------------------------

  /**
   * A run reported the files it edited (live `files` activity). When another task's run in the same project is still
   * live and has edited one of the same files, both chats get a warning naming the file and the other chat, once per
   * pair and file. Agents write straight to the project folder, so this cannot block the write; it makes sure one
   * teammate never overwrites another's work without the user knowing.
   */
  filesTouched(taskId: TaskId, runId: RunId, paths: readonly string[]): void {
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
        this.warnSameFile(taskId, otherId, p);
      }
    }
  }

  private warnSameFile(a: TaskId, b: TaskId, path: string): void {
    const ca = this.chatOfTask(a);
    const cb = this.chatOfTask(b);
    const nameOf = (c: LabeoChat | null, id: TaskId) => c?.teammate?.name ?? c?.title ?? this.d.uow.transaction((tx) => tx.tasks.get(id)?.title) ?? '';
    const at = this.d.clock.now();
    for (const [c, other, otherId] of [[ca, cb, b], [cb, ca, a]] as const) {
      if (!c) continue;
      this.append(c.id, { kind: 'notice', id: this.d.ids.next<string>(), at, code: 'same-file', agentId: null, path, other: nameOf(other, otherId) });
    }
  }

  private chatOfTask(taskId: TaskId): LabeoChat | null {
    return this.d.store.list().find((c) => c.entries.some((e) => e.kind === 'handoff' && e.childTaskId === taskId)) ?? null;
  }

  /** The user picked an agent on a choice card. Nothing is remembered for next time. */
  async choose(chatId: string, entryId: string, agentId: AgentId): Promise<boolean> {
    const c = this.d.store.get(chatId);
    const card = c?.entries.find((e): e is Extract<LabeoEntry, { kind: 'choice' }> => e.kind === 'choice' && e.id === entryId);
    if (!c || !card || card.resolved || !card.options.includes(agentId)) return false;
    this.save({ ...c, updatedAt: this.d.clock.now(), entries: c.entries.map((e) => (e === card ? { ...card, resolved: { agentId } } : e)) });
    await this.handoff(chatId, card.userEntryId, card.text, card.attachments, agentId, '', 'choice', this.summary(c, card.userEntryId));
    return true;
  }

  /** Remembers the composer's model picks for this chat (merged per agent). */
  setModels(chatId: string, models: LabeoModelPicks): boolean {
    const c = this.d.store.get(chatId);
    if (!c) return false;
    this.save({ ...c, models: { ...(c.models ?? {}), ...models } });
    return true;
  }

  rename(chatId: string, title: string): boolean {
    const c = this.d.store.get(chatId);
    const name = title.trim();
    if (!c || !name || name.length > 200) return false;
    if (c.teammate) return this.updateTeammate(chatId, name, c.teammate.role).ok;
    this.save({ ...c, title: name });
    return true;
  }

  /** Removes the Labeo chat only. Its child chats stay as ordinary chats in the list. */
  remove(chatId: string): boolean {
    if (!this.d.store.get(chatId)) return false;
    this.d.uow.transaction((tx) => { this.d.store.remove(chatId); tx.appendEvent({ type: 'labeo-chat.updated', chatId }); });
    return true;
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
      for (const r of this.routeRoles()) {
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
  foldSessions(): number {
    let added = 0;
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
      this.save({ ...c, updatedAt, entries });
      added += fresh.length / 2;
    }
    return added;
  }

  // ---- internals -----------------------------------------------------------------------------------------------

  /**
   * Every agent, not only the ones the cached status calls usable: a stale "not ready" must not take an agent out of
   * Auto for good. Whether the picked agent can run is checked per turn (`unavailable`), with a visible fallback.
   */
  private routeRoles(): RouteRole[] {
    return this.roles().map((r) => ({ agentId: r.agentId, name: r.displayName, role: r.role, mentions: r.mentions }));
  }

  private unavailable(agentId: AgentId): Promise<FallbackReason | null> {
    const b = this.blockedAgents.get(agentId);
    if (b && b.until > Date.parse(this.d.clock.now())) return Promise.resolve(b.reason);
    if (b) this.blockedAgents.delete(agentId);
    return this.d.unavailable ? this.d.unavailable(agentId) : Promise.resolve(this.d.usable(agentId) ? null : 'not-ready');
  }

  private async dispatch(chatId: string, userEntryId: string, text: string, attachments: readonly string[], agent: 'auto' | AgentId, summary: string): Promise<void> {
    const roles = this.routeRoles();
    if (roles.length === 0) {
      this.append(chatId, { kind: 'notice', id: this.d.ids.next<string>(), at: this.d.clock.now(), code: 'no-agent', agentId: null });
      return;
    }
    // A reply: an agent asked a question and waits. With the chip on that agent, or an open question decision, the next
    // message goes to that thread. In Auto a plain-text question (agents often end with "Shall I…?") must not capture
    // the conversation: the turn is still routed, and goes back to the waiting thread only when routing picks that
    // agent or cannot tell. "@claude" / "@cursor" or a different chip still wins.
    const c = this.d.store.get(chatId);
    const w = c ? this.waiting(c) : null;
    const replyable = w && !parseMention(text, roles) && (agent === 'auto' || agent === w.handoff.agentId);
    if (w && replyable && (agent !== 'auto' || w.decision)) {
      await this.reply(chatId, userEntryId, text, attachments, w);
      return;
    }
    const asker = this.d.adapters().find((a) => a.ask && this.d.usable(a.id)) ?? this.d.adapters().find((a) => a.ask);
    const r = await route({
      text, override: agent, roles, summary,
      ask: (prompt) => (asker ? this.d.ask(asker.id, prompt) : Promise.resolve(null)),
      unavailable: (id) => this.unavailable(id),
    });
    if (w && replyable && (r.kind === 'unclear' || (r.kind === 'chosen' && r.agentId === w.handoff.agentId && !r.fallback))) {
      await this.reply(chatId, userEntryId, text, attachments, w);
      return;
    }
    if (r.kind === 'none') {
      this.append(chatId, { kind: 'notice', id: this.d.ids.next<string>(), at: this.d.clock.now(), code: 'no-agent', agentId: null });
      return;
    }
    if (r.kind === 'unclear') {
      const options = roles.map((x) => x.agentId).filter((id) => this.d.usable(id));
      // A teammate's chat never asks "Who should handle this?": the message is for this teammate. Routing only picks
      // which agent runs the teammate's turn: the Implementation agent, else the first one that can run.
      if (c?.teammate) {
        const pick = implementationAgent(this.d.implementationAgent?.() ?? null, options.length > 0 ? options : roles.map((x) => x.agentId)).agentId as AgentId;
        await this.handoff(chatId, userEntryId, r.text, attachments, pick, r.reason, 'implementation-agent', summary);
        return;
      }
      // Auto does not ask: the Implementation agent takes the turn. The card stays only when no agent is connected, or
      // nothing is set and more than one agent is connected.
      const saved = this.d.implementationAgent?.() ?? null;
      if (agent === 'auto' && options.length > 0 && (saved || options.length === 1)) {
        const pick = implementationAgent(saved, options).agentId as AgentId;
        await this.handoff(chatId, userEntryId, r.text, attachments, pick, r.reason, 'implementation-agent', summary);
        return;
      }
      this.append(chatId, {
        kind: 'choice', id: this.d.ids.next<string>(), at: this.d.clock.now(), userEntryId, reason: r.reason, text: r.text,
        attachments: [...attachments], options: options.length > 0 ? options : roles.map((x) => x.agentId), resolved: null,
      });
      return;
    }
    await this.handoff(chatId, userEntryId, r.text, attachments, r.agentId, r.reason, r.by, summary, r.fallback);
  }

  /** Creates the child chat for this agent, or continues the one this Labeo chat already has with it. */
  private async handoff(chatId: string, userEntryId: string, text: string, attachments: readonly string[], agentId: AgentId, reason: string, by: RouteBy, summary: string, fallback?: Handoff['fallback']): Promise<void> {
    const fb = fallback ? { fallback } : {};
    const c = this.d.store.get(chatId);
    if (!c) return;
    const message = summary ? `${text}\n\n---\nContext from the Labeo chat so far (for reference):\n${summary}` : text;
    const previous = [...c.entries].reverse().find((e): e is Handoff => e.kind === 'handoff' && e.agentId === agentId && this.taskExists(e.childTaskId));
    const at = this.d.clock.now();
    // A model pick applies only while that model is selected (the chip / menu named this agent). Auto, @mentions and
    // choice cards run with routing's model: Claude's tier model, Cursor's default. Picks remembered from an earlier
    // manual turn never leak into an Auto turn.
    const manual = by === 'chip';
    const pick = manual ? c.models?.[agentId] : undefined;
    const model = pick ? { model: pick.model } : {};
    if (previous) {
      const child = this.d.taskView.get(previous.childTaskId);
      if (child && child.task.state.status !== 'cancelled') {
        if (!child.controls.followUp) {
          this.append(chatId, { kind: 'notice', id: this.d.ids.next<string>(), at, code: 'busy', agentId });
          return;
        }
        const runIndex = child.task.runIds.length;
        // The chat's pick applies from this turn on, like a pick in the child's own composer.
        // Not manual: clear a model left on the session by an earlier manual turn, so routing decides again.
        const want: LabeoModelPick = pick ?? { model: null, effort: null };
        if ((child.task.model ?? null) !== want.model) this.d.taskView.setModel(previous.childTaskId, want.model);
        if ((child.task.effort ?? null) !== want.effort) this.d.taskView.setEffort(previous.childTaskId, want.effort);
        if (!this.d.taskView.followUp(previous.childTaskId, message, attachments)) {
          this.append(chatId, { kind: 'notice', id: this.d.ids.next<string>(), at, code: 'handoff-failed', agentId });
          return;
        }
        this.append(chatId, { kind: 'handoff', id: this.d.ids.next<string>(), at, userEntryId, agentId, reason, by, childTaskId: previous.childTaskId, runIndex, reused: true, ...model, ...fb });
        return;
      }
    }
    const created = this.d.taskView.create({
      projectId: c.projectId, agentId, title: titleOf(text, 40), instruction: message, ruleSetIds: [], start: true,
      ...(pick ? { model: pick.model, effort: pick.effort } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(c.teammate ? { teammate: c.teammate } : {}),
    });
    if (!created.ok) {
      this.append(chatId, { kind: 'notice', id: this.d.ids.next<string>(), at, code: 'handoff-failed', agentId });
      return;
    }
    this.append(chatId, { kind: 'handoff', id: this.d.ids.next<string>(), at, userEntryId, agentId, reason, by, childTaskId: created.value, runIndex: 0, reused: false, ...model, ...fb });
  }

  /** Sends the user's reply to the waiting thread and resumes it, with the original question as context. */
  private async reply(chatId: string, userEntryId: string, text: string, attachments: readonly string[], w: Waiting): Promise<void> {
    const h = w.handoff;
    const at = this.d.clock.now();
    const child = this.d.taskView.get(h.childTaskId);
    if (!child) { this.append(chatId, { kind: 'notice', id: this.d.ids.next<string>(), at, code: 'handoff-failed', agentId: h.agentId }); return; }
    const runIndex = child.task.runIds.length;
    const entry = (): LabeoEntry => ({ kind: 'handoff', id: this.d.ids.next<string>(), at, userEntryId, agentId: h.agentId, reason: '', by: 'reply', childTaskId: h.childTaskId, runIndex, reused: true, ...(h.model ? { model: h.model } : {}) });
    if (w.decision && this.d.answer) {
      // Old-style question decision: the answer resumes the same agent session with "You asked … / The user answered …".
      const live = w.decision.origin.kind === 'labeo-mcp';
      if (await this.d.answer(w.decision.id, { kind: 'question', text })) {
        // A live (blocked) tool call continues inside the current run, so the existing handoff keeps showing it.
        if (!live) this.append(chatId, entry());
        return;
      }
    }
    if (!child.controls.followUp || !this.d.taskView.followUp(h.childTaskId, replyMessage(w.question, text), attachments)) {
      this.append(chatId, { kind: 'notice', id: this.d.ids.next<string>(), at, code: child.controls.followUp ? 'handoff-failed' : 'busy', agentId: h.agentId });
      return;
    }
    this.append(chatId, entry());
  }

  /** The latest handoff, when its agent is waiting for the user's reply. */
  private waiting(c: LabeoChat): Waiting | null {
    const all = c.entries.filter((e): e is Handoff => e.kind === 'handoff');
    const last = all.at(-1);
    if (!last) return null;
    const s = this.handoffState(last, all);
    return s.status === 'waiting' && s.question ? { handoff: last, question: s.question, decision: s.questionDecision } : null;
  }

  private append(chatId: string, entry: LabeoEntry): void {
    const c = this.d.store.get(chatId);
    if (c) this.save({ ...c, updatedAt: entry.at, entries: [...c.entries, entry] });
  }

  private save(chat: LabeoChat): void {
    this.d.uow.transaction((tx) => { this.d.store.put(chat); tx.appendEvent({ type: 'labeo-chat.updated', chatId: chat.id }); });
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

  /** A short text summary of the chat so far (before `beforeEntryId`, or all of it), for the routing model and the child. */
  summary(chat: LabeoChat, beforeEntryId?: string): string {
    const cut = beforeEntryId ? chat.entries.findIndex((e) => e.id === beforeEntryId) : -1;
    const entries = cut >= 0 ? chat.entries.slice(0, cut) : chat.entries;
    const names = new Map(this.d.adapters().map((a) => [a.id as string, a.displayName]));
    const all = entries.filter((e): e is Handoff => e.kind === 'handoff');
    const lines: string[] = [];
    for (const e of entries) {
      if (e.kind === 'user') lines.push(`You: ${clip(e.text, 160)}`);
      else if (e.kind === 'handoff') {
        const task = this.d.uow.transaction((tx) => tx.tasks.get(e.childTaskId));
        let reply: string | null = null;
        if (task) for (const r of this.runsOf(e, all, task).runIds) for (const a of this.d.activity.read(r)) if (a.kind === 'message' && a.source === 'agent-stream') reply = a.text;
        const answer = splitExplain(reply).answer;
        lines.push(`${names.get(e.agentId) ?? e.agentId}: ${answer ? clip(answer, 200) : '(working on it)'}`);
      }
    }
    let out = lines.slice(-SUMMARY_ITEMS).join('\n');
    if (out.length > SUMMARY_MAX) out = out.slice(out.length - SUMMARY_MAX);
    return out;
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
