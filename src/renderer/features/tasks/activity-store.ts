// The live view's data (M6). Entries arrive from history (after a restart) and from the push stream, possibly
// overlapping; they are kept once each, in order, per run. Listeners are told at most once per animation frame, so a
// burst of thousands of events costs one render. Pure: no React, no DOM (unit-tested with 100,000 entries).
import type { ActivityEntry } from '../../../core/types/events';
import type { SavedAttachment } from '../../../core/types/attachment';

export const ROW_HEIGHT = 28;

/** Run bookends that only add noise to the conversation. */
const HIDDEN_STATUS = new Set(['Started.', 'Finished.']);
/** Old runs stored a status line for Cursor's `usage` token metadata (no longer emitted); hidden, files untouched. */
const STALE_WARNING = /^cursor: unknown message type usage\s*$/;
const EXPLAIN_BLOCK = /\n?[ \t]*(`{3,}|~{3,})[ \t]*labeo-explain\b[^\n]*\n[\s\S]*?(?:\n[ \t]*\1[ \t]*(?=\n|$)|$)/g;

/** Removes the machine-readable `labeo-explain` fenced block(s) from an agent message. */
export function stripExplain(text: string): string {
  return text.includes('labeo-explain') ? text.replace(EXPLAIN_BLOCK, '').trimEnd() : text;
}

/** A reply sent from the Labeo chat carries the question it answers as context for the agent; the chat shows only the user's words. */
const REPLY_CONTEXT = '\n\n---\nContext for this reply: you asked the user:';
export function stripReplyContext(text: string): string {
  const own = stripGoalNote(text);
  const i = own.indexOf(REPLY_CONTEXT);
  return i >= 0 ? own.slice(0, i) : own;
}

/**
 * Display only: messages sent while the (removed) goal feature existed start with a hidden note for the agent. Stored
 * messages are never rewritten, so old chats keep hiding that prefix here. Nothing writes it any more.
 */
const GOAL_OPEN = '<labeo-goal>';
const GOAL_CLOSE = '</labeo-goal>';
export function stripGoalNote(text: string): string {
  if (!text.startsWith(GOAL_OPEN)) return text;
  const end = text.indexOf(GOAL_CLOSE);
  return end < 0 ? text : text.slice(end + GOAL_CLOSE.length).replace(/^\s+/, '');
}

/** The entry as the chat shows it, or null when it shouldn't be shown at all. */
export function forDisplay(e: ActivityEntry): ActivityEntry | null {
  if (e.kind === 'status' && HIDDEN_STATUS.has(e.text.trim())) return null;
  if (e.kind === 'status' && STALE_WARNING.test(e.text.trim())) return null;
  if (e.kind === 'message') {
    // The user's own words are shown as typed; agent text is trimmed (a block of deltas may start with a blank line).
    const text = e.source === 'user' ? stripReplyContext(e.text) : stripExplain(e.text).trim();
    if (!text.trim() && !(e.source === 'user' && e.attachments && e.attachments.length > 0)) return null;
    return text === e.text ? e : { ...e, text };
  }
  return e;
}

/** A streamed agent text chunk: consecutive ones of a run (adjacent seqs) are one text block in the chat. */
function isAgentText(e: ActivityEntry): boolean {
  return e.kind === 'message' && e.source === 'agent-stream';
}

/** One row before display filtering: `raw` holds the merged (unstripped) text of seqs raw.seq..last. */
interface Block { raw: ActivityEntry; last: number }

// Agent text chunks are merged into blocks the way the chat shows them: chunk n+1 of a run is appended to the block
// that ends with chunk n; any other line in between (tool, files, decision, a user message, a status) starts a new
// block. History goes through the same path, so old chats stored one line per delta read as normal paragraphs; the
// stored files are never rewritten.
export class ActivityStore {
  /** Sorted rows, text chunks already merged; hidden status lines are never kept. */
  private readonly blocks: Block[] = [];
  /** What the chat shows (blocks through `forDisplay`); rebuilt lazily after a change. */
  private view: ActivityEntry[] | null = [];
  /** Every seq seen per run (shown or hidden), so a late history line is never mistaken for a duplicate. */
  private readonly seen = new Map<string, Set<number>>();
  /** Per run: the highest seq with every line from 1 up to it seen; history is asked from there. */
  private readonly contiguous = new Map<string, number>();
  /** Per run: the earliest time seen, the chronological key when the run's place in the task is not known yet. */
  private readonly startedAt = new Map<string, string>();
  /** Per run: attachments carried by its hidden "Started." line (the first message's files). */
  private readonly started = new Map<string, readonly SavedAttachment[]>();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private scheduled = false;

  constructor(
    private readonly runOrder: (runId: string) => number = () => 0,
    private readonly schedule: (fn: () => void) => void = (fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => fn()) : setTimeout(fn, 16)),
  ) {}

  /**
   * Chronological order: run before run (the task's run order when both are known, else when each run started),
   * then seq within a run. So user1 → reply1 → user2 → reply2, whatever order the lines arrive in.
   */
  private before(a: ActivityEntry, b: ActivityEntry): boolean {
    if (a.runId !== b.runId) {
      const ra = this.runOrder(a.runId); const rb = this.runOrder(b.runId);
      if (ra !== rb && ra !== Number.MAX_SAFE_INTEGER && rb !== Number.MAX_SAFE_INTEGER) return ra < rb;
      const ta = this.startedAt.get(a.runId) ?? a.at; const tb = this.startedAt.get(b.runId) ?? b.at;
      if (ta !== tb) return ta < tb;
      return ra < rb;
    }
    return a.seq < b.seq;
  }

  /** Adds entries it doesn't have yet (by run and seq). Returns how many were new. */
  add(batch: readonly ActivityEntry[]): number {
    let added = 0;
    for (const raw of batch) {
      let seen = this.seen.get(raw.runId);
      if (!seen) { seen = new Set(); this.seen.set(raw.runId, seen); }
      if (seen.has(raw.seq)) continue;
      seen.add(raw.seq);
      let c = this.contiguous.get(raw.runId) ?? 0;
      while (seen.has(c + 1)) c++;
      this.contiguous.set(raw.runId, c);
      const first = this.startedAt.get(raw.runId);
      if (!first || raw.at < first) this.startedAt.set(raw.runId, raw.at);
      if (raw.kind === 'status' && HIDDEN_STATUS.has(raw.text.trim())) {
        // A first run's attachments ride on its (hidden) start line: kept for the instruction bubble.
        if (raw.attachments && raw.attachments.length > 0 && raw.text.trim() === 'Started.') { this.started.set(raw.runId, raw.attachments); added++; }
        continue;
      }
      // Insert from the end: almost always an append; a late line moves back to its place.
      let i = this.blocks.length;
      while (i > 0 && this.before(raw, this.blocks[i - 1]!.raw)) i--;
      const prev = this.blocks[i - 1]; const next = this.blocks[i];
      const joinsPrev = isAgentText(raw) && prev !== undefined && isAgentText(prev.raw) && prev.raw.runId === raw.runId && prev.last === raw.seq - 1;
      const joinsNext = isAgentText(raw) && next !== undefined && isAgentText(next.raw) && next.raw.runId === raw.runId && next.raw.seq === raw.seq + 1;
      if (joinsPrev && joinsNext) {
        prev.raw = { ...prev.raw, text: prev.raw.text + raw.text + next.raw.text };
        prev.last = next.last;
        this.blocks.splice(i, 1);
      } else if (joinsPrev) {
        prev.raw = { ...prev.raw, text: prev.raw.text + raw.text };
        prev.last = raw.seq;
      } else if (joinsNext) {
        next.raw = { ...raw, text: raw.text + next.raw.text };
      } else {
        this.blocks.splice(i, 0, { raw, last: raw.seq });
      }
      added++;
    }
    if (added > 0) { this.view = null; this.changed(); }
    return added;
  }

  /** What to ask history for: the last seq seen per run. */
  cursors(): Record<string, number> { return Object.fromEntries(this.contiguous); }

  private shown(): ActivityEntry[] {
    if (this.view) return this.view;
    const v: ActivityEntry[] = [];
    for (const b of this.blocks) { const e = forDisplay(b.raw); if (e) v.push(e); }
    this.view = v;
    return v;
  }

  /** The attachments sent with the chat's first message (under the instruction bubble), or null. */
  instructionAttachments(): { readonly runId: string; readonly attachments: readonly SavedAttachment[] } | null {
    let best: { runId: string; attachments: readonly SavedAttachment[] } | null = null;
    for (const [runId, attachments] of this.started) {
      if (!best || this.runOrder(runId) < this.runOrder(best.runId)) best = { runId, attachments };
    }
    return best;
  }

  get size(): number { return this.shown().length; }
  at(i: number): ActivityEntry | undefined { return this.shown()[i]; }
  slice(from: number, to: number): ActivityEntry[] { const v = this.shown(); return v.slice(Math.max(0, from), Math.min(v.length, to)); }

  subscribe = (l: () => void): (() => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  getVersion = (): number => this.version;

  private changed(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    this.schedule(() => {
      this.scheduled = false;
      this.version++;
      for (const l of this.listeners) l();
    });
  }
}

/** The rows to render for a scroll position: a window around the viewport, never the whole list. */
export function visibleRange(scrollTop: number, viewport: number, count: number, overscan = 10): { first: number; last: number } {
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - overscan);
  const last = Math.min(count, Math.ceil((scrollTop + viewport) / ROW_HEIGHT) + overscan);
  return { first, last };
}
