import { randomUUID } from 'node:crypto';
import type { Db } from './database';
import { createRepositories, type SqliteRepositories } from './repositories';
import type { DomainEvent, DomainEventEnvelope } from '../../core/types/events';
import type { EventOutbox, UnitOfWork } from '../../core/types/ports';
import type { EventId, IsoTimestamp } from '../../core/types/primitives';
import type { Clock } from '../../core/types/ports';

/** Events that are live-only and never written to the outbox (docs/02: `run.activity`). */
const LIVE_ONLY: ReadonlySet<DomainEvent['type']> = new Set(['run.activity']);

export interface SqliteUnitOfWork extends UnitOfWork {
  transaction<T>(fn: (tx: SqliteRepositories & { appendEvent(e: DomainEvent): void }) => T): T;
}

/**
 * One SQLite transaction per call. State changes and the events appended inside it commit together, or not at all,
 * so a crash can never leave a state without its event or the reverse. Subscribers are pumped after commit.
 */
export function createUnitOfWork(db: Db, clock: Clock, onCommit: () => void = () => {}): SqliteUnitOfWork {
  const repos = createRepositories(db);
  const insert = db.prepare('INSERT INTO outbox (id, at, type, event) VALUES (?, ?, ?, ?)');
  return {
    transaction<T>(fn: (tx: SqliteRepositories & { appendEvent(e: DomainEvent): void }) => T): T {
      let appended = 0;
      const result = db.transaction(() => fn({
        ...repos,
        appendEvent(e: DomainEvent) {
          if (LIVE_ONLY.has(e.type)) throw new Error(`${e.type} is live-only and must not go through the outbox`);
          insert.run(randomUUID(), clock.now(), e.type, JSON.stringify(e));
          appended++;
        },
      }))();
      if (appended > 0) onCommit();
      return result;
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
