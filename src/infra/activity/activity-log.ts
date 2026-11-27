// The live view's history (M6): every ActivityEntry of a run, appended to `runs/<runId>/activity.jsonl`, so the task
// view can rebuild a run's live view after an app restart or a recovery and then continue from the push stream.
// Text passes the redactor before it is written or pushed. Not the outbox: live lines are not domain events.
import { removeInside } from '../fs/remove-inside';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { ActivityEntry } from '../../core/types/events';
import type { IsoTimestamp, RunId } from '../../core/types/primitives';

export type ActivityInput = Omit<ActivityEntry, 'seq' | 'at'>;
const MAX_TEXT = 4000;
const MAX_PATHS = 50;

export interface ActivityLog {
  append(input: ActivityInput): ActivityEntry;
  /** Entries of one run after `afterSeq`, oldest first. */
  read(runId: RunId, afterSeq?: number): ActivityEntry[];
  /** Time of the run's last entry, or null (reads only the end of the file). */
  lastAt(runId: RunId): IsoTimestamp | null;
  on(listener: (e: ActivityEntry) => void): () => void;
  /** Deletes `runs/<runId>/` (activity, transcript) when the user deletes the chat. Only inside the runs folder. */
  removeRun(runId: RunId): void;
}

export function createActivityLog(o: { readonly runsDir: string; readonly redact: (s: string) => string; readonly now: () => IsoTimestamp }): ActivityLog {
  const seqs = new Map<RunId, number>();
  const last = new Map<RunId, IsoTimestamp>();
  const bus = new EventEmitter();
  bus.setMaxListeners(0);
  const file = (runId: RunId) => path.join(o.runsDir, runId, 'activity.jsonl');

  function tail(runId: RunId): ActivityEntry | null {
    const f = file(runId);
    let fd: number | null = null;
    try {
      fd = fs.openSync(f, 'r');
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, 16 * 1024);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      const lines = buf.toString('utf8').split('\n').filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) { try { return JSON.parse(lines[i] ?? '') as ActivityEntry; } catch { /* partial first line */ } }
      return null;
    } catch { return null; } finally { if (fd !== null) fs.closeSync(fd); }
  }

  return {
    append(input) {
      const seq = (seqs.get(input.runId) ?? tail(input.runId)?.seq ?? 0) + 1;
      seqs.set(input.runId, seq);
      const text = o.redact(input.text.length > MAX_TEXT ? `${input.text.slice(0, MAX_TEXT)}…` : input.text);
      const entry: ActivityEntry = { ...input, seq, at: o.now(), text, paths: input.paths.slice(0, MAX_PATHS).map((p) => o.redact(p)) };
      try {
        fs.mkdirSync(path.dirname(file(input.runId)), { recursive: true });
        fs.appendFileSync(file(input.runId), `${JSON.stringify(entry)}\n`);
      } catch { /* the live view still gets it; history is best effort */ }
      last.set(input.runId, entry.at);
      bus.emit('entry', entry);
      return entry;
    },
    removeRun(runId) {
      seqs.delete(runId); last.delete(runId);
      removeInside(o.runsDir, runId);
    },
    read(runId, afterSeq = 0) {
      let text = '';
      try { text = fs.readFileSync(file(runId), 'utf8'); } catch { return []; }
      const out: ActivityEntry[] = [];
      for (const l of text.split('\n')) {
        if (!l) continue;
        try { const e = JSON.parse(l) as ActivityEntry; if (e.seq > afterSeq) out.push(e); } catch { /* a torn last line after a crash */ }
      }
      return out;
    },
    lastAt(runId) { return last.get(runId) ?? tail(runId)?.at ?? null; },
    on(listener) { bus.on('entry', listener); return () => { bus.off('entry', listener); }; },
  };
}
