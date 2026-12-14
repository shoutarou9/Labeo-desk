// A handoff note built in memory when a turn moves to another AI. Nothing here is stored.
import type { ExplainCard, HandoffStatus } from '../../core/types/labeo-chat';

const NOTE_MAX = 2_000;
const REPLY_CLIP = 80;

/** One finished turn of the chat, oldest first. */
export interface HandoffNoteTurn {
  readonly userText: string;
  readonly agentName: string;
  readonly explain: ExplainCard | null;
  /** The agent's reply with the `labeo-explain` block already removed. */
  readonly reply: string;
  readonly files: readonly string[];
  readonly ended: HandoffStatus;
}

/**
 * Five-section note for the AI taking over. At most 2,000 characters: older turns are dropped first.
 * Goal, the newest turn's Done line, and Open items stay.
 */
export function buildHandoffNote(input: { readonly firstUser: string; readonly turns: readonly HandoffNoteTurn[] }): string {
  const goal = goalOf(input.firstUser);
  let kept = input.turns.slice();
  while (kept.length > 1 && compose(goal, kept).length > NOTE_MAX) kept = kept.slice(1);
  if (compose(goal, kept).length <= NOTE_MAX) return compose(goal, kept);
  return shrink(goal, kept);
}

function compose(goal: string, turns: readonly HandoffNoteTurn[]): string {
  const newest = [...turns].reverse();
  const done = newest.map((t) => `- ${t.agentName}: ${t.explain?.what.trim() ? oneLine(t.explain.what) : clip(t.reply, REPLY_CLIP) || '(no reply)'}`);
  const decisions = newest.flatMap((t) => (t.explain?.why ? [`- ${t.agentName}: ${oneLine(t.explain.why)}`] : []));
  const last = newest[0];
  const open = [
    ...newest.flatMap((t) => (t.explain?.watchOut ? [`- ${oneLine(t.explain.watchOut)}`] : [])),
    ...(last?.ended === 'failed' ? ['- The last turn failed.'] : []),
    ...(last?.ended === 'waiting' ? ['- The last turn is waiting for an answer.'] : []),
  ];
  const files: string[] = [];
  for (const t of newest) for (const f of t.files) {
    if (files.includes(f)) continue;
    files.push(f);
    if (files.length === 20) break;
  }
  return [
    section('Goal', goal ? [goal] : []),
    section('Done', done),
    section('Decisions and reasons', decisions),
    section('Open items and cautions', open),
    section('Files touched', files.map((f) => `- ${f}`)),
  ].join('\n\n');
}

/** Shortens the newest turn until the note fits. Goal, its Done line, and Open items keep their starts. */
function shrink(goal: string, turns: readonly HandoffNoteTurn[]): string {
  const last = turns[turns.length - 1];
  if (!last) return compose(goal, turns);
  let g = goal;
  let explain = last.explain ? { ...last.explain, steps: last.explain.steps } : null;
  let reply = last.reply;
  let files = [...last.files];
  const earlier = turns.slice(0, -1);
  const pack = () => compose(g, [...earlier, { ...last, explain, reply, files }]);
  for (let i = 0; i < 48; i++) {
    const text = pack();
    if (text.length <= NOTE_MAX) return text;
    if (files.length > 0) { files = files.slice(0, -1); continue; }
    if (explain?.why) { explain = { ...explain, why: shorter(explain.why) }; continue; }
    if (explain?.what && explain.what.length > 24) { explain = { ...explain, what: shorter(explain.what) ?? explain.what }; continue; }
    if (reply.length > 24) { reply = shorter(reply) ?? reply; continue; }
    if (explain?.watchOut && explain.watchOut.length > 24) { explain = { ...explain, watchOut: shorter(explain.watchOut) }; continue; }
    if (g.length > 24) { g = shorter(g) ?? g; continue; }
    return text.length > NOTE_MAX ? text.slice(0, NOTE_MAX) : text;
  }
  const text = pack();
  return text.length > NOTE_MAX ? text.slice(0, NOTE_MAX) : text;
}

function shorter(s: string): string | null {
  const next = s.slice(0, Math.max(0, s.length - Math.ceil(s.length / 4))).trimEnd();
  return next ? next : null;
}

function section(title: string, lines: readonly string[]): string {
  return [title, ...(lines.length > 0 ? lines : ['(none)'])].join('\n');
}

/** The first one or two sentences, with the spacing they already had. No sentence end: the whole request. */
function goalOf(text: string): string {
  const one = oneLine(text);
  if (!one) return '';
  let end = 0;
  let found = 0;
  for (let i = 0; i < one.length && found < 2; i++) {
    if ('.。！？!?'.includes(one[i]!)) { found++; end = i + 1; }
  }
  return found === 0 ? one : one.slice(0, end).trim();
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function clip(s: string, n: number): string {
  const one = oneLine(s);
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}
