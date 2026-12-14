// Rev 16: the sidebar's organisation per task (key `task-sidebar:<taskId>`) and the workspace preferences (key
// `ui-prefs`), both in the settings table. Neither touches a task, run or decision.
import type { Db } from './database';
import type { TaskOrganizationStore, UiPreferencesStore } from '../../core/types/ports';
import { DEFAULT_UI_PREFERENCES, NO_ORGANIZATION, UI_PREFERENCE_KEYS, type TaskOrganization, type UiPreferences } from '../../core/types/task-view';

const upsert = 'INSERT INTO settings (key, doc) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET doc = excluded.doc';

export function createTaskOrganizationStore(db: Db): TaskOrganizationStore {
  const read = db.prepare('SELECT doc FROM settings WHERE key = ?');
  const write = db.prepare(upsert);
  const get = (taskId: string): TaskOrganization => {
    const row = read.get(`task-sidebar:${taskId}`) as { doc: string } | undefined;
    return row ? { ...NO_ORGANIZATION, ...(JSON.parse(row.doc) as Partial<TaskOrganization>) } : NO_ORGANIZATION;
  };
  return {
    get,
    update(taskId, patch) {
      const next = { ...get(taskId), ...patch };
      write.run(`task-sidebar:${taskId}`, JSON.stringify(next));
      return next;
    },
  };
}

export function createUiPreferencesStore(db: Db): UiPreferencesStore {
  return {
    get() {
      const row = db.prepare("SELECT doc FROM settings WHERE key = 'ui-prefs'").get() as { doc: string } | undefined;
      if (!row) return DEFAULT_UI_PREFERENCES;
      // Only known keys: a document saved by an older version (e.g. the removed left sidebar's width) still reads.
      const stored = JSON.parse(row.doc) as Record<string, unknown>;
      const known = Object.fromEntries(UI_PREFERENCE_KEYS.filter((k) => k in stored).map((k) => [k, stored[k]]));
      return { ...DEFAULT_UI_PREFERENCES, ...(known as Partial<UiPreferences>) };
    },
    set(p) { db.prepare(upsert).run('ui-prefs', JSON.stringify(p)); },
  };
}
