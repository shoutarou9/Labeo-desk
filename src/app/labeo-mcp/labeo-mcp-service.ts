// LabeoMcpHandler (docs/05 "Tools", M5): what each Labeo MCP tool does. Inputs arrive already validated by infra.
// Everything an agent sends is a claim, labelled as the agent's. Subtask tools stay off until 08 Phase 7.
import type { LabeoMcpCall, LabeoMcpCallContext, LabeoMcpError, LabeoMcpHandler, LabeoMcpResult } from '../../core/types/mcp';
import type { AnyDecisionRequest, DecisionAnswer } from '../../core/types/decision';
import { questionMarkdown } from '../../core/policy/question-text';

import type { Clock, IdFactory } from '../../core/types/ports';
import type { DecisionId, McpCallId, Result, RunId } from '../../core/types/primitives';
import { applyRun, applyTask, type ActivityInput, type Uow } from '../orchestrator/run-orchestrator';

type Answer = Extract<DecisionAnswer, { kind: 'question' | 'choice' }>;
type Live = ActivityInput;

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
  }) {}

  async handle(ctx: LabeoMcpCallContext, call: LabeoMcpCall): Promise<Result<LabeoMcpResult, LabeoMcpError>> {
    const run = this.d.uow.transaction((tx) => tx.runs.get(ctx.runId));
    if (!run || run.taskId !== ctx.taskId) return { ok: false, error: { kind: 'not-found', detail: 'run' } };
    const active = run.state.status === 'running' || run.state.status === 'awaiting-input';
    if (!active) return { ok: false, error: { kind: 'run-ended' } };
    const bundle = run.startedWith.rules;
    switch (call.tool) {
      case 'labeo_get_rules': {
        const kinds = call.input.kinds;
        return { ok: true, value: { tool: call.tool, bundleHash: bundle.hash, rules: kinds ? bundle.rules.filter((r) => kinds.includes(r.kind)) : bundle.rules } };
      }
      case 'labeo_get_skill': {
        const s = bundle.rules.find((r) => r.kind === 'skill' && r.name === call.input.name);
        if (!s || s.kind !== 'skill') return { ok: false, error: { kind: 'not-found', detail: `skill ${call.input.name}` } };
        this.d.transcript?.(ctx.runId, `labeo_get_skill ${s.name}`); // the "rules used" view shows which skills were opened
        return { ok: true, value: { tool: call.tool, name: s.name, body: s.body, files: s.files } };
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
    const opened = uow.transaction((tx) => {
      const run = tx.runs.get(ctx.runId);
      if (!run || run.state.status !== 'running') return false; // one open decision per run (the run is already waiting)
      const req = { id: decisionId, taskId: ctx.taskId, origin: { kind: 'labeo-mcp', runId: ctx.runId, callId: ctx.callId, pendingAt }, prompt, explanation: input.why ? { what: input.question, why: input.why, risk: 'unknown', conceptId: null } : null, status: { state: 'open' }, createdAt: clock.now() } as AnyDecisionRequest;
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
    uow.transaction((tx) => {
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
