// Automatic routing: which model (and, only on failover, which agent) runs a turn. Pure functions; the orchestrator
// wires them in. Rules:
// - The model changes only at turn boundaries; a model set explicitly on the chat always wins.
// - Claude Code: light = haiku, normal = sonnet, heavy = plan with opus then implement with sonnet (same agent).
//   Models come from the SDK's own list when it has them, else the CLI aliases.
// - Cursor: its cost tiers can't be verified, so every tier uses its existing default selection (model = null).
// - One escalation per turn, within the same agent. Failover to the other connected agent only on usage limit,
//   auth error or crash, in a fresh session seeded with a summary.
import type { AgentRunReport, ModelOption } from '../../core/types/adapter';
import type { AgentId } from '../../core/types/primitives';
import type { FailoverReason } from '../../core/types/task';
import type { Tier } from './classifier';

export const CLAUDE_ID = 'claude-code' as AgentId;
export const CURSOR_ID = 'cursor-cli' as AgentId;

type Family = 'haiku' | 'sonnet' | 'opus';
const TIER_FAMILY: Record<Tier, Family> = { light: 'haiku', normal: 'sonnet', heavy: 'sonnet' };

/** The model id for a Claude family: the SDK list's row for it when there is exactly one clear match, else the alias. */
export function resolveClaudeModel(family: Family, models: readonly ModelOption[] | null | undefined): string {
  const rows = (models ?? []).filter((m) => m.id !== null);
  // The SDK lists aliases (`opus`, `sonnet`, `haiku`) and/or full ids; an exact alias row wins.
  const exact = rows.find((m) => m.id === family);
  if (exact) return exact.id!;
  const hits = rows.filter((m) => m.id!.toLowerCase().includes(family) && !/\[1m\]/i.test(m.id!));
  return hits.length === 1 ? hits[0]!.id! : family;
}

export interface TurnPlan {
  /** Model for the implementing step. Null = the agent's own default. */
  readonly model: string | null;
  /** Heavy on Claude: a planning step with this model first (same agent, plan mode, then the session is resumed). */
  readonly planModel: string | null;
  /** True when the model came from routing (false: an explicit chat model, or the agent's default). */
  readonly routed: boolean;
}

/** The models for one turn of `agentId` at `tier`. `explicit` = the model set on the chat (wins over routing). */
export function planTurn(agentId: AgentId, tier: Tier, explicit: string | null, models: readonly ModelOption[] | null): TurnPlan {
  if (explicit) return { model: explicit, planModel: null, routed: false };
  if (agentId !== CLAUDE_ID) return { model: null, planModel: null, routed: false };
  return {
    model: resolveClaudeModel(TIER_FAMILY[tier], models),
    planModel: tier === 'heavy' ? resolveClaudeModel('opus', models) : null,
    routed: true,
  };
}

/** The tier above, or null at the top. */
export function nextTier(t: Tier): Tier | null { return t === 'light' ? 'normal' : t === 'normal' ? 'heavy' : null; }

const CANNOT_COMPLETE = /\b(i (?:can(?:no|')t|could(?:n't| not)|was unable to|am unable to) (?:complete|finish|fix|implement|do)|unable to (?:complete|finish)|beyond (?:my|the) (?:scope|ability))\b/i;
const TESTS_FAILED = /\b(?:tests?|build|typecheck|compilation)\b[^.\n]{0,40}\b(?:still )?(?:fail(?:s|ed|ing)?|broken|errors?)\b/i;

/** The agent's own last message says tests / the build / typecheck fail. */
export function reportsTestFailure(finalMessage: string | null | undefined): boolean {
  return TESTS_FAILED.test(finalMessage ?? '') && !/(?:all|now) (?:tests? )?pass/i.test(finalMessage ?? '');
}

/**
 * Did the turn report it couldn't finish, or that tests / the build fail after its change? `testsFailed`: a failure
 * Labeo saw itself (none today: Labeo doesn't run the project's tests), OR'ed with what the agent says.
 */
export function needsEscalation(report: AgentRunReport, testsFailed = false): boolean {
  const o = report.outcome;
  if (o.kind === 'agent-error') return o.category === 'context-overflow' || o.category === 'tool-failure' || o.category === 'unknown';
  if (o.kind !== 'completed') return false;
  if (testsFailed) return true;
  const msg = report.finalMessage ?? '';
  return CANNOT_COMPLETE.test(msg) || reportsTestFailure(msg);
}

/** Escalate only on Claude (Cursor has one model for every tier), only once, only below heavy, never on an explicit model. */
export function escalationTier(agentId: AgentId, tier: Tier, plan: TurnPlan, alreadyEscalated: boolean): Tier | null {
  if (alreadyEscalated || !plan.routed || agentId !== CLAUDE_ID) return null;
  return nextTier(tier);
}

/** Usage limit, auth error or crash: the only reasons to move the turn to the other agent. */
export function isFailoverOutcome(o: AgentRunReport['outcome']): boolean {
  if (o.kind === 'crashed') return true;
  return o.kind === 'agent-error' && (o.category === 'auth' || o.category === 'rate-limit' || o.category === 'quota');
}

/** The reason shown for a failover outcome. */
export function failoverReasonOf(o: AgentRunReport['outcome']): FailoverReason {
  if (o.kind === 'agent-error' && o.category === 'auth') return 'not-signed-in';
  if (o.kind === 'agent-error' && (o.category === 'quota' || o.category === 'rate-limit')) return 'usage-limit';
  return 'crashed';
}

/** The other connected agent, or null. */
export function failoverAgent(current: AgentId, connected: readonly AgentId[]): AgentId | null {
  return connected.find((a) => a !== current) ?? null;
}

const SEED_MAX = 2_000;
const SEED_FILES = 50;
/**
 * First message of a session that takes over from another agent: the task, a short summary of the chat, the files
 * changed so far, and this turn's request. `why`: 'failover' (the other agent stopped) or 'switch' (the user picked a
 * model of this agent for the next message). One handoff for both cases.
 */
export function failoverSeed(instruction: string, summary: string, request: string, opts: { readonly why?: 'failover' | 'switch'; readonly files?: readonly string[] } = {}): string {
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const files = [...new Set(opts.files ?? [])];
  return [
    opts.why === 'switch'
      ? 'You are taking over this task from another agent: the user chose you for the next message.'
      : 'You are taking over this task from another agent that stopped (usage limit, sign-in problem or crash).',
    'The workspace already contains its changes so far. Check the current state of the files before you edit.',
    '',
    `Task: ${clip(instruction.trim(), SEED_MAX)}`,
    ...(summary.trim() ? ['', `Conversation so far (summary): ${clip(summary.trim(), SEED_MAX)}`] : []),
    ...(files.length > 0 ? ['', `Files changed so far: ${files.slice(0, SEED_FILES).join(', ')}${files.length > SEED_FILES ? ` (+${files.length - SEED_FILES} more)` : ''}`] : []),
    ...(request.trim() && request.trim() !== instruction.trim() ? ['', `Current request: ${clip(request.trim(), SEED_MAX)}`] : []),
  ].join('\n');
}

/** Planning step's instruction, and the message that hands the plan to the implementing step (same session). */
export function planInstruction(request: string): string {
  return [
    'Plan this change before anyone writes code. Read what you need; do not edit files.',
    'Reply with a concise written spec: goal, files to change and how, edge cases, and how to verify (tests/build).',
    '',
    request,
  ].join('\n');
}
export function implementMessage(plan: string): string {
  return `Implement this plan now. Follow it, adjust only where the code requires it, and run the tests or build to verify.\n\n${plan.trim()}`;
}
export const ESCALATE_MESSAGE = 'The previous attempt did not finish the task or left tests/build failing. Continue from the current state and complete it, then verify.';

/**
 * A concise summary of the chat for a failover seed: the last messages of the last runs, user lines and the agent's
 * replies, each clipped. Built in memory only; never logged or stored.
 */
export function chatSummary(entries: readonly { readonly kind: string; readonly source: string; readonly text: string }[], max = 1_500): string {
  const lines = entries
    .filter((e) => e.kind === 'message' && e.text.trim())
    .map((e) => `${e.source === 'user' ? 'User' : 'Agent'}: ${e.text.replace(/\s+/g, ' ').trim().slice(0, 300)}`);
  const out: string[] = [];
  let n = 0;
  for (let i = lines.length - 1; i >= 0 && n + lines[i]!.length <= max; i--) { out.unshift(lines[i]!); n += lines[i]!.length + 1; }
  return out.join('\n');
}

/** Where a turn stands between two sessions of the same run. */
export interface TurnState {
  readonly agentId: AgentId;
  readonly tier: Tier;
  readonly plan: TurnPlan;
  /** The session that just ended was the planning step. */
  readonly planning: boolean;
  readonly escalated: boolean;
  readonly failedOver: boolean;
}

/** What the run does after a session ended. */
export type NextAction =
  | { readonly kind: 'stop' }
  /** Planning done: implement in the same session with the written plan (or from scratch when there is no plan). */
  | { readonly kind: 'implement'; readonly plan: string | null }
  /** One tier up, same agent, continuing the session. */
  | { readonly kind: 'escalate'; readonly tier: Tier }
  /** Usage limit / auth error / crash: the other connected agent, fresh seeded session. */
  | { readonly kind: 'failover'; readonly agentId: AgentId };

/**
 * The routing decision after a session: failover first (the agent can't go on), then plan → implement, then one
 * escalation. `stopped`: the user stopped or cancelled. `connected`: agents that can run now (only read on failover).
 */
export function decideNext(s: TurnState, report: AgentRunReport, ctx: { readonly stopped: boolean; readonly connected: readonly AgentId[] }): NextAction {
  const o = report.outcome;
  if (ctx.stopped || o.kind === 'cancelled' || o.kind === 'asked-user') return { kind: 'stop' };
  if (isFailoverOutcome(o)) {
    const other = s.failedOver ? null : failoverAgent(s.agentId, ctx.connected);
    return other ? { kind: 'failover', agentId: other } : { kind: 'stop' };
  }
  if (s.planning) {
    const text = o.kind === 'completed' && report.sessionRef ? report.finalMessage?.trim() ?? '' : '';
    return { kind: 'implement', plan: text || null };
  }
  if (!needsEscalation(report) || !report.sessionRef) return { kind: 'stop' };
  const up = escalationTier(s.agentId, s.tier, s.plan, s.escalated);
  return up ? { kind: 'escalate', tier: up } : { kind: 'stop' };
}
