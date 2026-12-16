import { randomUUID } from 'node:crypto';
import type { Db } from './database';
import { createRepositories, type SqliteRepositories } from './repositories';
import type { DomainEvent, DomainEventEnvelope } from '../../core/types/events';
import { StaleSave, type Clock, type EventOutbox, type RecordedChange, type SaveClerk, type UnitOfWork } from '../../core/types/ports';
import type { EventId, IsoTimestamp } from '../../core/types/primitives';

/** Events that are live-only and never written to the outbox (docs/02: `run.activity`). */
const LIVE_ONLY: ReadonlySet<DomainEvent['type']> = new Set(['run.activity']);
const READ_WRITE = 'read transaction cannot write; use write';
const PROJECTS = 'projects are not saved through write';
/** Thrown only to roll the clerk's local transaction back. Never leaves `write`. */
const ROLLBACK = new Error('rollback');

type Tx = SqliteRepositories & { appendEvent(e: DomainEvent): void };
type RecordedTable = Extract<RecordedChange, { kind: 'put' }>['table'];

export interface SqliteUnitOfWork extends UnitOfWork {
  transaction<T>(fn: (tx: Tx) => T): T;
  write<T>(fn: (tx: Tx) => T): Promise<T>;
}

const block = (repo: object, message: string): object => new Proxy(repo, {
  get(target, prop, receiver) {
    if (prop === 'put' || prop === 'remove') return () => { throw new Error(message); };
    const value = Reflect.get(target, prop, receiver);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});

function recordRepo(repo: { put(entity: object, expected: number | null): { ok: boolean }; remove(id: string): void }, table: RecordedTable, changes: RecordedChange[]) {
  const idOf = (entity: object) => table === 'explanations' ? String((entity as { runId: string }).runId) : String((entity as { id: string }).id);
  return new Proxy(repo, {
    get(target, prop, receiver) {
      if (prop === 'put') return (entity: object, expected: number | null) => {
        const result = target.put(entity, expected);
        if (result.ok) changes.push({ kind: 'put', table, id: idOf(entity), entity: JSON.parse(JSON.stringify(entity)) as unknown, expectedRevision: expected });
        return result;
      };
      if (prop === 'remove') return (id: string) => {
        target.remove(id);
        changes.push({ kind: 'remove', table, id });
      };
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * One SQLite transaction per call. State changes and the events appended inside it commit together, or not at all,
 * so a crash can never leave a state without its event or the reverse. Subscribers are pumped after commit.
 * `clerk`: `write` records task/run/workspace/change-set/decision/explanation/outbox changes, rolls back, and hands them over.
 */
export function createUnitOfWork(db: Db, clock: Clock, onCommit: () => void = () => {}, clerk: SaveClerk | null = null): SqliteUnitOfWork {
  const repos = createRepositories(db);
  const insert = db.prepare('INSERT INTO outbox (id, at, type, event) VALUES (?, ?, ?, ?)');
  const readRepos = (): SqliteRepositories => ({
    projects: block(repos.projects, READ_WRITE) as SqliteRepositories['projects'],
    tasks: block(repos.tasks, READ_WRITE) as SqliteRepositories['tasks'],
    runs: block(repos.runs, READ_WRITE) as SqliteRepositories['runs'],
    workspaces: block(repos.workspaces, READ_WRITE) as SqliteRepositories['workspaces'],
    changeSets: block(repos.changeSets, READ_WRITE) as SqliteRepositories['changeSets'],
    decisions: block(repos.decisions, READ_WRITE) as SqliteRepositories['decisions'],
    ruleSets: block(repos.ruleSets, READ_WRITE) as SqliteRepositories['ruleSets'],
    explanations: block(repos.explanations, READ_WRITE) as SqliteRepositories['explanations'],
  });
  const recordRepos = (changes: RecordedChange[]): SqliteRepositories => ({
    projects: block(repos.projects, PROJECTS) as SqliteRepositories['projects'],
    tasks: recordRepo(repos.tasks, 'tasks', changes) as SqliteRepositories['tasks'],
    runs: recordRepo(repos.runs, 'runs', changes) as SqliteRepositories['runs'],
    workspaces: recordRepo(repos.workspaces, 'workspaces', changes) as SqliteRepositories['workspaces'],
    changeSets: recordRepo(repos.changeSets, 'change_sets', changes) as SqliteRepositories['changeSets'],
    decisions: recordRepo(repos.decisions, 'decisions', changes) as SqliteRepositories['decisions'],
    ruleSets: repos.ruleSets,
    explanations: recordRepo(repos.explanations, 'explanations', changes) as SqliteRepositories['explanations'],
  });

  /** `changes` null: commit. Otherwise record and let the caller roll back. */
  const apply = <T>(fn: (tx: Tx) => T, changes: RecordedChange[] | null): { result: T; events: number } => {
    let events = 0;
    const tx: Tx = {
      ...(changes ? recordRepos(changes) : repos),
      appendEvent(e: DomainEvent) {
        if (LIVE_ONLY.has(e.type)) throw new Error(`${e.type} is live-only and must not go through the outbox`);
        const id = randomUUID();
        const at = clock.now();
        insert.run(id, at, e.type, JSON.stringify(e));
        events++;
        changes?.push({ kind: 'event', id, at, event: JSON.parse(JSON.stringify(e)) as DomainEvent });
      },
    };
    return { result: fn(tx), events };
  };

  const commit = <T>(fn: (tx: Tx) => T): T => {
    let out!: { result: T; events: number };
    db.transaction(() => { out = apply(fn, null); })();
    if (out.events > 0) onCommit();
    return out.result;
  };

  const rolledBack = <T>(fn: (tx: Tx) => T, changes: RecordedChange[]): { result: T; events: number } => {
    let out!: { result: T; events: number };
    let failed = false;
    let error: unknown;
    try {
      db.transaction(() => {
        try { out = apply(fn, changes); }
        catch (e) { failed = true; error = e; }
        throw ROLLBACK;
      })();
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    }
    if (failed) throw error;
    return out;
  };

  let tail: Promise<void> = Promise.resolve();
  const enqueue = <T>(job: () => Promise<T>): Promise<T> => {
    const run = tail.then(job, job);
    tail = run.then(() => undefined, () => undefined);
    return run;
  };

  return {
    transaction<T>(fn: (tx: Tx) => T): T {
      if (!clerk) return commit(fn);
      return db.transaction(() => fn({ ...readRepos(), appendEvent() { throw new Error(READ_WRITE); } }))();
    },
    write<T>(fn: (tx: Tx) => T): Promise<T> {
      if (!clerk) {
        try { return Promise.resolve(commit(fn)); }
        catch (e) { return Promise.reject(e); }
      }
      const save = clerk.save.bind(clerk);
      return enqueue(async () => {
        const run = () => {
          const changes: RecordedChange[] = [];
          return { changes, out: rolledBack(fn, changes) };
        };
        let pass = run();
        try {
          await save(pass.changes);
        } catch (e) {
          if (!(e instanceof StaleSave)) throw e;
          pass = run();
          await save(pass.changes);
        }
        if (pass.out.events > 0) onCommit();
        return pass.out.result;
      });
    },
  };
}

type Row = { sequence: number; id: string; at: string; event: string };
const toEnvelope = (r: Row): DomainEventEnvelope => ({ id: r.id as EventId, sequence: r.sequence, at: r.at as IsoTimestamp, event: JSON.parse(r.event) as DomainEvent });

/**
 * Outbox reader. Each consumer keeps its own offset in `outbox_consumers`, advanced only after its handler
 * succeeded, so a crash replays (at-least-once) instead of losing an event.
 */
export class SqliteOutbox implements EventOutbox {
  private readonly consumers = new Map<string, { handler: (e: DomainEventEnvelope) => Promise<void>; running: boolean; again: boolean }>();
  /** `onError`: a consumer's handler threw. Its offset stays put, so the event is redelivered on the next notify. */
  constructor(private readonly db: Db, private readonly onError: (consumerId: string, error: unknown) => void = () => {}) {}

  readAfter(sequence: number, limit: number): readonly DomainEventEnvelope[] {
    return (this.db.prepare('SELECT sequence, id, at, event FROM outbox WHERE sequence > ? ORDER BY sequence LIMIT ?').all(sequence, limit) as Row[]).map(toEnvelope);
  }

  offset(consumerId: string): number {
    const row = this.db.prepare('SELECT last_sequence FROM outbox_consumers WHERE consumer_id = ?').get(consumerId) as { last_sequence: number } | undefined;
    return row?.last_sequence ?? 0;
  }

  /**
   * A consumer that has never run starts at the current end of the outbox instead of replaying all history (M7: the
   * notification consumer added to an existing database must not notify about last month's tasks). No-op afterwards.
   */
  startAtEndIfNew(consumerId: string): void {
    const max = (this.db.prepare('SELECT COALESCE(MAX(sequence), 0) AS m FROM outbox').get() as { m: number }).m;
    this.db.prepare('INSERT OR IGNORE INTO outbox_consumers (consumer_id, last_sequence) VALUES (?, ?)').run(consumerId, max);
  }

  subscribe(consumerId: string, handler: (e: DomainEventEnvelope) => Promise<void>): () => void {
    // Idempotent: subscribing an id again swaps its handler in place. A fresh entry would start a second pump on the
    // same offset while the first is still running, and deliver every event twice.
    const existing = this.consumers.get(consumerId);
    const entry = existing ?? { handler, running: false, again: false };
    entry.handler = handler;
    if (!existing) this.consumers.set(consumerId, entry);
    void this.pump(consumerId);
    return () => { if (this.consumers.get(consumerId) === entry) this.consumers.delete(consumerId); };
  }

  /** Call after every commit that appended events. */
  notify(): void { for (const id of this.consumers.keys()) void this.pump(id); }

  private async pump(consumerId: string): Promise<void> {
    const c = this.consumers.get(consumerId);
    if (!c) return;
    if (c.running) { c.again = true; return; }
    c.running = true;
    try {
      do {
        c.again = false;
        for (;;) {
          if (!this.db.open) return; // closed while a handler was running (shutdown)
          const batch = this.readAfter(this.offset(consumerId), 100);
          if (batch.length === 0) break;
          for (const env of batch) {
            if (!this.consumers.has(consumerId)) return;
            try { await c.handler(env); } catch (e) { this.onError(consumerId, e); return; }
            if (!this.db.open) return;
            this.db.prepare('INSERT INTO outbox_consumers (consumer_id, last_sequence) VALUES (?, ?) ON CONFLICT(consumer_id) DO UPDATE SET last_sequence = excluded.last_sequence').run(consumerId, env.sequence);
          }
        }
      } while (c.again);
    } finally {
      c.running = false;
    }
  }
}
