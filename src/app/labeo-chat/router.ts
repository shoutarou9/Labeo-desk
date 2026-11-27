// Labeo chat routing: which agent handles a message. Every rule here is generic; what each agent is for comes only
// from the role descriptions the user wrote (or the adapters' editable defaults), passed in as `roles`.
//
// Order: an `@mention` at the start of the message → the composer chip → only one agent → the model's match against the
// role descriptions. When the model is unsure, names no known agent, or cannot be asked, the result is `unclear` and
// the user picks (a choice card). Nothing is remembered from any of it.
import type { AgentId } from '../../core/types/primitives';
import type { FallbackReason, RouteBy } from '../../core/types/labeo-chat';

export interface RouteRole {
  readonly agentId: AgentId;
  readonly name: string;
  readonly role: string;
  readonly mentions: readonly string[];
}

export type RouteResult =
  | {
      readonly kind: 'chosen'; readonly agentId: AgentId; readonly reason: string; readonly by: RouteBy; readonly text: string;
      /** Set when the agent the routing picked could not run and another one took the turn (shown on that turn). */
      readonly fallback?: { readonly from: AgentId; readonly reason: FallbackReason };
    }
  | { readonly kind: 'unclear'; readonly reason: string; readonly text: string }
  /** The picked agent cannot run and no other agent can either. */
  | { readonly kind: 'none'; readonly agentId: AgentId; readonly reason: FallbackReason; readonly text: string };

export interface RouteInput {
  readonly text: string;
  /** The composer chip: 'auto' or an agent id. */
  readonly override: 'auto' | AgentId;
  readonly roles: readonly RouteRole[];
  /** A short summary of the Labeo chat so far (helps with "do the same for…"). */
  readonly summary?: string;
  /** The model call (mocked in tests). Null / throw = cannot ask. */
  readonly ask: (prompt: string) => Promise<string | null>;
  /**
   * Checked per turn, after the pick: why the agent cannot run now, or null when it can. Absent = every agent can run.
   * When the pick cannot run, the turn goes to the first other agent that can, and the result says so (no silent switch).
   */
  readonly unavailable?: (agentId: AgentId) => Promise<FallbackReason | null>;
}

const MAX_REASON = 100;
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, MAX_REASON);

/** `@word` at the very start of the message (case-insensitive), matched against each agent's mentions and id. */
export function parseMention(text: string, roles: readonly RouteRole[]): { readonly agentId: AgentId; readonly rest: string } | null {
  const m = /^\s*@([\p{L}\p{N}_-]+)[\s,:、。]*/u.exec(text);
  if (!m) return null;
  const word = m[1]!.toLowerCase();
  const hit = roles.find((r) => r.mentions.some((x) => x.toLowerCase() === word) || r.agentId.toLowerCase() === word);
  return hit ? { agentId: hit.agentId, rest: text.slice(m[0].length).trim() } : null;
}

/** The prompt the routing model gets: the agents with their roles, the message, and the reply format. */
export function buildRoutingPrompt(text: string, roles: readonly RouteRole[], summary = ''): string {
  const agents = roles.map((r) => `- id: ${r.agentId}\n  name: ${r.name}\n  role: ${r.role.replace(/\s+/g, ' ').trim() || '(no description)'}`).join('\n');
  return [
    'You route a request to one member of a team of AI agents. The work can be of any kind (research, writing, planning, design, coding). Each member has a role the user wrote.',
    'Pick the member whose role fits the request best. If two roles fit about equally, or the request fits none, answer "unclear".',
    'Do not do the task. Do not use tools.',
    '',
    'Team:',
    agents,
    ...(summary ? ['', 'Conversation so far (for context):', summary] : []),
    '',
    'Request:',
    '<<<',
    text,
    '>>>',
    '',
    'Reply with only one line of JSON, nothing else:',
    '{"agent": "<one id from the team, or unclear>", "reason": "<one short phrase, in the language of the request>"}',
  ].join('\n');
}

/** Reads the model's reply. Anything that is not a known id is `unclear`. */
export function parseRoutingReply(reply: string, roles: readonly RouteRole[]): { readonly agentId: AgentId | null; readonly reason: string } {
  const json = /\{[\s\S]*?\}/.exec(reply)?.[0];
  if (json) {
    try {
      const o = JSON.parse(json) as { agent?: unknown; reason?: unknown };
      const id = typeof o.agent === 'string' ? o.agent.trim() : '';
      const reason = typeof o.reason === 'string' ? oneLine(o.reason) : '';
      const hit = roles.find((r) => r.agentId === id);
      return { agentId: hit ? hit.agentId : null, reason };
    } catch { /* fall through */ }
  }
  // Lenient fallback: "<id>: reason" / "<id> | reason" on the first line.
  const first = reply.trim().split('\n')[0] ?? '';
  const hit = roles.find((r) => new RegExp(`^\\W*${r.agentId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(first));
  return hit ? { agentId: hit.agentId, reason: oneLine(first.slice(first.indexOf(hit.agentId) + hit.agentId.length).replace(/^[\s:|\-–—]+/, '')) } : { agentId: null, reason: '' };
}

export async function route(input: RouteInput): Promise<RouteResult> {
  const r = await pick(input);
  if (r.kind !== 'chosen' || !input.unavailable) return r;
  const why = await safeCheck(input.unavailable, r.agentId);
  if (!why) return r;
  for (const other of input.roles) {
    if (other.agentId === r.agentId) continue;
    if (!(await safeCheck(input.unavailable, other.agentId))) {
      return { kind: 'chosen', agentId: other.agentId, reason: r.reason, by: r.by, text: r.text, fallback: { from: r.agentId, reason: why } };
    }
  }
  return { kind: 'none', agentId: r.agentId, reason: why, text: r.text };
}

async function safeCheck(check: (id: AgentId) => Promise<FallbackReason | null>, id: AgentId): Promise<FallbackReason | null> {
  try { return await check(id); } catch { return 'not-ready'; }
}

/** The pick itself, from the message alone. Runs for every message: nothing from earlier turns decides the agent. */
async function pick(input: RouteInput): Promise<RouteResult> {
  const { roles } = input;
  const mention = parseMention(input.text, roles);
  if (mention) return { kind: 'chosen', agentId: mention.agentId, reason: '', by: 'mention', text: mention.rest || input.text.trim() };
  const text = input.text.trim();
  if (input.override !== 'auto') {
    const hit = roles.find((r) => r.agentId === input.override);
    if (hit) return { kind: 'chosen', agentId: hit.agentId, reason: '', by: 'chip', text };
  }
  if (roles.length === 0) return { kind: 'unclear', reason: '', text };
  if (roles.length === 1) return { kind: 'chosen', agentId: roles[0]!.agentId, reason: '', by: 'only-agent', text };
  let reply: string | null = null;
  try { reply = await input.ask(buildRoutingPrompt(text, roles, input.summary)); } catch { reply = null; }
  if (!reply) return { kind: 'unclear', reason: '', text };
  const parsed = parseRoutingReply(reply, roles);
  return parsed.agentId
    ? { kind: 'chosen', agentId: parsed.agentId, reason: parsed.reason, by: 'model', text }
    : { kind: 'unclear', reason: parsed.reason, text };
}
