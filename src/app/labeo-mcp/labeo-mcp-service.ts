// LabeoMcpHandler (docs/05 "Tools", M5): what each Labeo MCP tool does. Inputs arrive already validated by infra.
// Everything an agent sends is a claim, labelled as the agent's. Subtask tools stay off until 08 Phase 7.
import type { LabeoMcpCall, LabeoMcpCallContext, LabeoMcpError, LabeoMcpHandler, LabeoMcpResult } from '../../core/types/mcp';
import type { AnyDecisionRequest, DecisionAnswer } from '../../core/types/decision';
import { questionMarkdown } from '../../core/policy/question-text';

import type { Clock, IdFactory } from '../../core/types/ports';
import type { DecisionId, McpCallId, Result, RunId, TaskId } from '../../core/types/primitives';
import { applyRun, applyTask, type ActivityInput, type RustRunStart, type Uow } from '../orchestrator/run-orchestrator';

type Answer = Extract<DecisionAnswer, { kind: 'question' | 'choice' }>;
type Live = ActivityInput;

function skillError(name: string, version: string, error: string): Result<LabeoMcpResult, LabeoMcpError> {
  if (error === 'not-found') return { ok: false, error: { kind: 'not-found', detail: `skill ${name}` } };
  if (error === 'version-not-found') return { ok: false, error: { kind: 'not-found', detail: `version ${version}` } };
  const detail = error === 'invalid-version' ? 'version is outside history'
    : error === 'body-too-long' || error === 'description-too-long' ? error
      : 'could not write the skill';
  return { ok: false, error: { kind: 'invalid-input', detail } };
}

/** Windows drive (`C:\` / `C:/`), UNC, or a leading `/` or `\`. Independent of the host OS. */
function isAbsPath(p: string): boolean {
  return p.startsWith('/') || p.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(p);
}

/** Join a relative cwd onto the workspace and collapse `.` / `..`. Pure string work; no Node path APIs. */
function resolveRelCwd(workspace: string, rel: string): string {
  const win = workspace.includes('\\') || rel.includes('\\') || /^[A-Za-z]:/.test(workspace);
  const sep = win ? '\\' : '/';
  const raw = `${workspace.replace(/[\\/]+$/, '')}${sep}${rel}`.replace(/\\/g, '/');
  const drive = /^[A-Za-z]:/.exec(raw)?.[0];
  const rooted = Boolean(drive) || raw.startsWith('/');
  const out: string[] = [];
  for (const part of (drive ? raw.slice(2) : raw).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (out.length) out.pop(); continue; }
    out.push(part);
  }
  if (drive) return drive + sep + out.join(sep);
  if (rooted) return sep + out.join(sep);
  return out.join(sep) || '.';
}

/** What the agent's MCP client will wait, minus a margin: `pending` must come before the client gives up. */
export function decisionWaitMs(mcpToolTimeoutMs: number | null): number {
  const timeout = mcpToolTimeoutMs ?? 60_000; // unknown (Cursor SDK): assume 60 s
  return Math.max(1_000, Math.min(timeout - 15_000, Math.round(timeout * 0.9)));
}

interface Waiting { readonly runId: RunId; readonly decisionId: DecisionId; readonly resolve: (r: { kind: 'answered'; answer: Answer } | { kind: 'pending' } | { kind: 'run-ended' }) => void }

export class LabeoMcpService implements LabeoMcpHandler {
  private readonly lastProgress = new Map<RunId, number>();
  private readonly waiting = new Map<McpCallId, Waiting>();

  constructor(private readonly d: {
    readonly uow: Uow;
    readonly clock: Clock;
    readonly ids: IdFactory;
    /** Live-only events for the board and the task view (not the outbox; docs/02 `run.activity`). */
    readonly live: { publish(e: Live): void };
    /** One line per progress report into the run's transcript. */
    readonly transcript?: (runId: RunId, line: string) => void;
    /** Overrides `decisionWaitMs` (tests). */
    readonly decisionWaitMs?: (runId: RunId) => number;
    readonly progressEveryMs?: number;
    /** A decision from `labeo_request_decision` is open and the run waits (the inbox and notifications listen here). */
    readonly onDecisionOpened?: (decisionId: DecisionId, runId: RunId) => void | Promise<void>;
    /**
     * The skill vault on disk. `labeo_skill_history` and `labeo_restore_skill` use this, not the rule snapshot stored
     * on the run (that snapshot is what `labeo_get_rules` / `labeo_get_skill` return).
     */
    readonly skills: {
      history(name: string): { readonly changelog: string; readonly versions: readonly { readonly name: string; readonly at: string }[] } | null;
      restore(name: string, version: string, chat: { readonly id: string; readonly title: string }): { readonly ok: true } | { readonly ok: false; readonly error: string };
    };
    /** The Labeo chat this task belongs to. Null when the run is not a chat handoff (the task title is used instead). */
    readonly chatOf: (taskId: TaskId) => { readonly id: string; readonly title: string } | null;
    /** Ask the UI to open a built-in terminal tab and run the command. Fire-and-forget. */
    readonly onTerminalRun?: (e: { readonly command: string; readonly cwd: string; readonly title: string | null }) => void;
    /** Tauri: Rust saves the decision and the run/task transitions. Absent: this process does. */
    readonly rustRunStart?: RustRunStart;
  }) {}

  async handle(ctx: LabeoMcpCallContext, call: LabeoMcpCall): Promise<Result<LabeoMcpResult, LabeoMcpError>> {
    const run = this.d.uow.transaction((tx) => tx.runs.get(ctx.runId));
    if (!run || run.taskId !== ctx.taskId) return { ok: false, error: { kind: 'not-found', detail: 'run' } };
    const active = run.state.status === 'running' || run.state.status === 'awaiting-input';
    if (!active) return { ok: false, error: { kind: 'run-ended' } };
    switch (call.tool) {
      case 'labeo_get_rules': {
        const bundle = run.startedWith.rules;
        const kinds = call.input.kinds;
        return { ok: true, value: { tool: call.tool, bundleHash: bundle.hash, rules: kinds ? bundle.rules.filter((r) => kinds.includes(r.kind)) : bundle.rules } };
      }
      case 'labeo_get_skill': {
        const bundle = run.startedWith.rules;
        const s = bundle.rules.find((r) => r.kind === 'skill' && r.name === call.input.name);
        if (!s || s.kind !== 'skill') return { ok: false, error: { kind: 'not-found', detail: `skill ${call.input.name}` } };
        this.d.transcript?.(ctx.runId, `labeo_get_skill ${s.name}`); // the "rules used" view shows which skills were opened
        return { ok: true, value: { tool: call.tool, name: s.name, body: s.body, files: s.files } };
      }
      case 'labeo_skill_history': {
        const h = this.d.skills.history(call.input.name);
        if (!h) return { ok: false, error: { kind: 'not-found', detail: `skill ${call.input.name}` } };
        this.d.transcript?.(ctx.runId, `labeo_skill_history ${call.input.name}`);
        return { ok: true, value: { tool: call.tool, name: call.input.name, changelog: h.changelog, versions: h.versions } };
      }
      case 'labeo_restore_skill': {
        const restored = this.d.skills.restore(call.input.name, call.input.version, this.chatFor(ctx.taskId));
        if (!restored.ok) return skillError(call.input.name, call.input.version, restored.error);
        this.d.transcript?.(ctx.runId, `labeo_restore_skill ${call.input.name} ${call.input.version}`);
        return { ok: true, value: { tool: call.tool, name: call.input.name, version: call.input.version } };
      }
      case 'labeo_run_in_terminal': {
        const ws = this.d.uow.transaction((tx) => tx.workspaces.get(run.workspaceId));
        if (!ws) return { ok: false, error: { kind: 'not-found', detail: 'workspace' } };
        const cwd = call.input.cwd ? (isAbsPath(call.input.cwd) ? call.input.cwd : resolveRelCwd(ws.path, call.input.cwd)) : ws.path;
        this.d.onTerminalRun?.({ command: call.input.command, cwd, title: call.input.title });
        this.d.transcript?.(ctx.runId, `labeo_run_in_terminal ${call.input.command.slice(0, 120)}`);
        return { ok: true, value: { tool: call.tool, started: true, cwd, command: call.input.command } };
      }
      case 'labeo_report_progress': {
        const now = Date.parse(this.d.clock.now());
        const last = this.lastProgress.get(ctx.runId) ?? -Infinity;
        if (now - last < (this.d.progressEveryMs ?? 1000)) return { ok: true, value: { tool: call.tool, accepted: false } }; // coalesced
        this.lastProgress.set(ctx.runId, now);
        this.d.live.publish({ runId: ctx.runId, taskId: ctx.taskId, kind: 'progress', source: 'labeo-mcp', text: call.input.message, paths: call.input.paths, step: call.input.step });
        this.d.transcript?.(ctx.runId, `labeo progress (agent's claim): ${call.input.message}`);
        return { ok: true, value: { tool: call.tool, accepted: true } };
      }
      case 'labeo_request_decision': return this.requestDecision(ctx, call.input, run.startedWith.capabilities.mcpToolTimeoutMs);
      default: return { ok: false, error: { kind: 'disabled', tool: call.tool } };
    }
  }

  private async requestDecision(ctx: LabeoMcpCallContext, input: Extract<LabeoMcpCall, { tool: 'labeo_request_decision' }>['input'], timeoutMs: number | null): Promise<Result<LabeoMcpResult, LabeoMcpError>> {
    const { uow, clock } = this.d;
    const decisionId = this.d.ids.next<DecisionId>();
    const wait = this.d.decisionWaitMs?.(ctx.runId) ?? decisionWaitMs(timeoutMs);
    const pendingAt = new Date(Date.parse(clock.now()) + wait).toISOString();
    const [first, ...rest] = input.options;
    const prompt = first
      ? { kind: 'choice' as const, text: input.question, options: [first, ...rest] as const }
      : { kind: 'question' as const, text: input.question, suggestedAnswers: [] };
    const req = { id: decisionId, taskId: ctx.taskId, origin: { kind: 'labeo-mcp', runId: ctx.runId, callId: ctx.callId, pendingAt }, prompt, explanation: input.why ? { what: input.question, why: input.why, risk: 'unknown', conceptId: null } : null, status: { state: 'open' }, createdAt: clock.now() } as AnyDecisionRequest;
    const opened = this.d.rustRunStart
      ? await this.d.rustRunStart.openDecision(req)
      : await uow.write((tx) => {
        const run = tx.runs.get(ctx.runId);
        if (!run || run.state.status !== 'running') return false; // one open decision per run (the run is already waiting)
        tx.decisions.put(req, null);
        tx.appendEvent({ type: 'decision.opened', decisionId, taskId: ctx.taskId });
        applyRun(tx, ctx.runId, { type: 'decision-needed', decisionId }, clock.now());
        applyTask(tx, ctx.taskId, { type: 'run-awaiting-input', runId: ctx.runId, decisionId, decisionKind: prompt.kind }, clock.now());
        return true;
      });
    if (!opened) return { ok: false, error: { kind: 'limit-reached', limit: 'open-decisions-per-run' } };
    void this.d.onDecisionOpened?.(decisionId, ctx.runId);
    this.d.live.publish({ runId: ctx.runId, taskId: ctx.taskId, kind: 'decision', source: 'labeo-mcp', text: `Asks: ${questionMarkdown(input.question, input.options.map((o) => o.label))}`, paths: [], step: null });
    const outcome = await new Promise<{ kind: 'answered'; answer: Answer } | { kind: 'pending' } | { kind: 'run-ended' }>((resolve) => {
      const timer = setTimeout(() => { this.waiting.delete(ctx.callId); resolve({ kind: 'pending' }); }, wait);
      this.waiting.set(ctx.callId, { runId: ctx.runId, decisionId, resolve: (r) => { clearTimeout(timer); this.waiting.delete(ctx.callId); resolve(r); } });
    });
    if (outcome.kind === 'answered') return { ok: true, value: { tool: 'labeo_request_decision', status: outcome } };
    if (outcome.kind === 'run-ended') return { ok: false, error: { kind: 'run-ended' } };
    // Pending: the decision stays open and is answered after the turn (a resume run); the agent ends its turn now.
    if (this.d.rustRunStart) {
      if (!await this.d.rustRunStart.mcpPending(decisionId, ctx.runId, ctx.taskId)) throw new Error('rust save failed');
    } else await uow.write((tx) => {
      const d = tx.decisions.get(decisionId);
      if (!d || d.status.state !== 'open') return;
      tx.decisions.put({ ...d, origin: { kind: 'agent-turn-ended', runId: ctx.runId } } as AnyDecisionRequest, tx.decisions.revisionOf(decisionId));
      const run = tx.runs.get(ctx.runId);
      if (run?.state.status === 'awaiting-input') {
        applyRun(tx, ctx.runId, { type: 'decision-deferred' }, clock.now());
        applyTask(tx, ctx.taskId, { type: 'decision-deferred', decisionId }, clock.now());
      }
    });
    this.d.live.publish({ runId: ctx.runId, taskId: ctx.taskId, kind: 'status', source: 'labeo', text: 'No answer yet. Your answer will start a new run that continues from here.', paths: [], step: null });
    return { ok: true, value: { tool: 'labeo_request_decision', status: { kind: 'pending' } } };
  }

  /** Chat name and id for the changelog. A handoff uses the Labeo chat; anything else uses the task. */
  private chatFor(taskId: TaskId): { id: string; title: string } {
    const chat = this.d.chatOf(taskId);
    if (chat && chat.id.trim() && chat.title.trim()) return { id: chat.id, title: chat.title };
    const task = this.d.uow.transaction((tx) => tx.tasks.get(taskId));
    return { id: taskId, title: task?.title?.trim() || 'chat' };
  }

  /** The orchestrator delivers the user's answer here; the blocked tool call returns it to the agent. */
  resolveDecision(callId: McpCallId, answer: Answer): boolean {
    const w = this.waiting.get(callId);
    if (!w) return false;
    w.resolve({ kind: 'answered', answer });
    return true;
  }

  runEnded(runId: RunId): void {
    for (const w of [...this.waiting.values()]) if (w.runId === runId) w.resolve({ kind: 'run-ended' });
    this.lastProgress.delete(runId);
  }
}
