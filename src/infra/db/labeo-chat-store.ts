// Labeo chats (key `labeo-chat:<id>`), in the settings table. Plain JSON documents; nothing here is a secret.
import type { Db } from './database';
import type { LabeoChatStore } from '../../core/types/ports';
import type { LabeoChat } from '../../core/types/labeo-chat';

const upsert = 'INSERT INTO settings (key, doc) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET doc = excluded.doc';
const PREFIX = 'labeo-chat:';

export function createLabeoChatStore(db: Db): LabeoChatStore {
  const parse = (doc: string): LabeoChat | null => {
    try {
      const c = JSON.parse(doc) as LabeoChat;
      if (!c || typeof c !== 'object' || typeof c.id !== 'string') return null;
      // Older chats may lack entries or still hold choice cards; keep the document readable.
      return { ...c, entries: Array.isArray(c.entries) ? c.entries : [] };
    } catch { return null; }
  };
  return {
    list() {
      const rows = db.prepare("SELECT doc FROM settings WHERE key LIKE 'labeo-chat:%'").all() as { doc: string }[];
      return rows.map((r) => parse(r.doc)).filter((c): c is LabeoChat => c !== null);
    },
    get(id) {
      const row = db.prepare('SELECT doc FROM settings WHERE key = ?').get(PREFIX + id) as { doc: string } | undefined;
      return row ? parse(row.doc) : null;
    },
    put(chat) { db.prepare(upsert).run(PREFIX + chat.id, JSON.stringify(chat)); },
    remove(id) { db.prepare('DELETE FROM settings WHERE key = ?').run(PREFIX + id); },
  };
}

