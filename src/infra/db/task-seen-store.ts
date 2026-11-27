import type { Db } from './database';
import type { TaskSeenStore } from '../../core/types/ports';
import type { IsoTimestamp } from '../../core/types/primitives';

/** TaskSeenStore in the settings table (key `task-seen:<taskId>`). */
export function createTaskSeenStore(db: Db): TaskSeenStore {
  return {
    seenAt(taskId) {
      const row = db.prepare('SELECT doc FROM settings WHERE key = ?').get(`task-seen:${taskId}`) as { doc: string } | undefined;
      return row ? (JSON.parse(row.doc) as IsoTimestamp) : null;
    },
    markSeen(taskId, at) {
      db.prepare('INSERT INTO settings (key, doc) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET doc = excluded.doc').run(`task-seen:${taskId}`, JSON.stringify(at));
    },
  };
}
