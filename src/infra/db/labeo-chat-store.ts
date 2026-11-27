// Labeo chats (key `labeo-chat:<id>`) and the user's agent role descriptions (key `agent-roles`), in the settings
// table. Plain JSON documents; nothing here is a secret.
import type { Db } from './database';
import type { AgentRoleStore, LabeoChatStore } from '../../core/types/ports';
import type { LabeoChat } from '../../core/types/labeo-chat';

const upsert = 'INSERT INTO settings (key, doc) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET doc = excluded.doc';
const PREFIX = 'labeo-chat:';

export function createLabeoChatStore(db: Db): LabeoChatStore {
  const parse = (doc: string): LabeoChat | null => { try { return JSON.parse(doc) as LabeoChat; } catch { return null; } };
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

export function createAgentRoleStore(db: Db): AgentRoleStore {
  const all = (): Record<string, string> => {
    const row = db.prepare("SELECT doc FROM settings WHERE key = 'agent-roles'").get() as { doc: string } | undefined;
    try { return row ? (JSON.parse(row.doc) as Record<string, string>) : {}; } catch { return {}; }
  };
  return {
    all,
    set(agentId, role) {
      const next = { ...all() };
      if (role === null || !role.trim()) delete next[agentId];
      else next[agentId] = role.trim();
      db.prepare(upsert).run('agent-roles', JSON.stringify(next));
    },
  };
}
