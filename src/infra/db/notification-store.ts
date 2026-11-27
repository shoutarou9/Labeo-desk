// NotificationStore (M7) in SQLite: the inbox and unread counts. The `toast` column is legacy (desktop notifications
// were removed); new rows store 'none'.
import type { Db } from './database';
import type { NotificationStore } from '../../core/types/ports';
import type { NotificationRecord } from '../../core/types/notification';
import type { NotificationId } from '../../core/types/primitives';

type Row = { doc: string; read_at: string | null };
const toRecord = (r: Row): NotificationRecord => {
  // Rows written by older builds also carry toast fields; the inbox ignores them.
  const { actions: _a, toast: _t, ...doc } = JSON.parse(r.doc) as NotificationRecord & { actions?: unknown; toast?: unknown };
  return { ...doc, readAt: r.read_at as NotificationRecord['readAt'] };
};

export function createNotificationStore(db: Db): NotificationStore {
  const byId = db.prepare('SELECT doc, read_at FROM notifications WHERE id = ?');
  const bySource = db.prepare('SELECT doc, read_at FROM notifications WHERE source_key = ?');
  const insert = db.prepare('INSERT OR IGNORE INTO notifications (id, source_key, task_id, created_at, read_at, toast, doc) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const readOne = db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND read_at IS NULL');
  return {
    insert(n) {
      const r = insert.run(n.id, n.sourceKey, n.taskId, n.createdAt, n.readAt, 'none', JSON.stringify(n));
      if (r.changes > 0) return { record: n, created: true };
      return { record: toRecord(bySource.get(n.sourceKey) as Row), created: false };
    },
    get(id) { const r = byId.get(id) as Row | undefined; return r ? toRecord(r) : null; },
    list({ limit, unreadOnly }) {
      const sql = `SELECT doc, read_at FROM notifications ${unreadOnly ? 'WHERE read_at IS NULL ' : ''}ORDER BY created_at DESC, rowid DESC LIMIT ?`;
      return (db.prepare(sql).all(limit) as Row[]).map(toRecord);
    },
    markRead(ids, at) {
      if (ids === 'all') return db.prepare('UPDATE notifications SET read_at = ? WHERE read_at IS NULL').run(at).changes;
      return db.transaction(() => ids.reduce((n, id: NotificationId) => n + readOne.run(at, id).changes, 0))();
    },
    markTaskRead(taskId, at) { return db.prepare('UPDATE notifications SET read_at = ? WHERE task_id = ? AND read_at IS NULL').run(at, taskId).changes; },
    counts() {
      const rows = db.prepare('SELECT task_id AS t, COUNT(*) AS n FROM notifications WHERE read_at IS NULL GROUP BY task_id').all() as { t: string; n: number }[];
      const unreadByTask: Record<string, number> = {};
      let unread = 0;
      for (const r of rows) { unreadByTask[r.t] = r.n; unread += r.n; }
      return { unread, unreadByTask };
    },
  };
}
