// Labeo chat routing: which agent handles a message. No model call: the user picks the agent in the composer.
//
// Order: an `@mention` at the start of the message → the composer pick → Auto = pickAutoAgent (kind of request,
// previous AI, available agents). When that agent cannot run, the first other agent that can takes the
// turn, and the result says so (no silent switch). Nothing is remembered from any of it.
import type { AgentId } from '../../core/types/primitives';
import type { FallbackReason, RouteBy } from '../../core/types/labeo-chat';
import { pickAutoAgent } from '../routing/auto-agent';

export interface RouteAgent {
  readonly agentId: AgentId;
  readonly mentions: readonly string[];
}

export type RouteResult =
  | {
      readonly kind: 'chosen'; readonly agentId: AgentId; readonly by: RouteBy; readonly text: string;
      /** Set when the picked agent could not run and another one took the turn (shown on that turn). */
      readonly fallback?: { readonly from: AgentId; readonly reason: FallbackReason };
    }
  /** No agent is installed, or the picked agent cannot run and no other agent can either. */
  | { readonly kind: 'none'; readonly text: string };

export interface RouteInput {
  readonly text: string;
  /** The composer pick: 'auto' or an agent id. */
  readonly override: 'auto' | AgentId;
  readonly agents: readonly RouteAgent[];
  /** Auto's fallback agent (the saved Implementation agent); absent or unknown = the first agent. */
  readonly defaultAgent?: string | null | undefined;
  /** The AI that ran the previous turn; Auto keeps it for a short continuation. */
  readonly previousAgent?: AgentId | null | undefined;
  /** Agents that can take this turn. Absent = every agent in `agents`. */
  readonly available?: readonly AgentId[] | undefined;
  /** Checked per turn, after the pick: why the agent cannot run now, or null when it can. Absent = every agent can run. */
  readonly unavailable?: (agentId: AgentId) => Promise<FallbackReason | null>;
}

/** `@word` at the very start of the message (case-insensitive), matched against each agent's mentions and id. */
export function parseMention(text: string, agents: readonly RouteAgent[]): { readonly agentId: AgentId; readonly rest: string } | null {
  const m = /^\s*@([\p{L}\p{N}_-]+)[\s,:、。]*/u.exec(text);
  if (!m) return null;
  const word = m[1]!.toLowerCase();
  const hit = agents.find((r) => r.mentions.some((x) => x.toLowerCase() === word) || r.agentId.toLowerCase() === word);
  return hit ? { agentId: hit.agentId, rest: text.slice(m[0].length).trim() } : null;
}

export async function route(input: RouteInput): Promise<RouteResult> {
  const r = pick(input);
  if (r.kind !== 'chosen' || !input.unavailable) return r;
  const why = await safeCheck(input.unavailable, r.agentId);
  if (!why) return r;
  for (const other of input.agents) {
    if (other.agentId === r.agentId) continue;
    if (!(await safeCheck(input.unavailable, other.agentId))) {
      return { kind: 'chosen', agentId: other.agentId, by: r.by, text: r.text, fallback: { from: r.agentId, reason: why } };
    }
  }
  return { kind: 'none', text: r.text };
}

async function safeCheck(check: (id: AgentId) => Promise<FallbackReason | null>, id: AgentId): Promise<FallbackReason | null> {
  try { return await check(id); } catch { return 'not-ready'; }
}

function pick(input: RouteInput): RouteResult {
  const { agents } = input;
  const mention = parseMention(input.text, agents);
  if (mention) return { kind: 'chosen', agentId: mention.agentId, by: 'mention', text: mention.rest || input.text.trim() };
  const text = input.text.trim();
  if (input.override !== 'auto') {
    const hit = agents.find((r) => r.agentId === input.override);
    if (hit) return { kind: 'chosen', agentId: hit.agentId, by: 'chip', text };
  }
  if (agents.length === 0) return { kind: 'none', text };
  if (agents.length === 1) return { kind: 'chosen', agentId: agents[0]!.agentId, by: 'only-agent', text };
  const pool = input.available ? agents.filter((r) => input.available!.includes(r.agentId)) : agents;
  const picked = pickAutoAgent({
    text, agents: pool.length > 0 ? pool : agents, previousAgent: input.previousAgent, defaultAgent: input.defaultAgent,
  });
  return { kind: 'chosen', agentId: picked ?? agents[0]!.agentId, by: 'auto', text };
}
