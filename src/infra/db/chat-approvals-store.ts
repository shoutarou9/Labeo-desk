// Approvals in the settings table; never a task, run or decision, never command output or any secret.
// Old per-project keys (`project-auto-approve:<id>`, `project-edit-mode:<id>`) are no longer read.
// Per chat (key `chat-approvals:<taskId>`): its "Allow for this chat" command prefixes.
import type { Db } from './database';
import { chatCommandPrefix } from '../../core/policy/approvals';

const upsert = 'INSERT INTO settings (key, doc) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET doc = excluded.doc';
const MAX_COMMANDS = 100;

interface ChatDoc { readonly mode?: unknown; readonly commands?: readonly string[] }

export interface ChatApprovalsStore {
  commands(taskId: string): readonly string[];
  /** Stores the command's prefix (see `chatCommandPrefix`); false when none may be stored. */
  allowCommand(taskId: string, command: string): boolean;
  removeTask(taskId: string): void;
}

export function createChatApprovalsStore(db: Db): ChatApprovalsStore {
  const read = db.prepare('SELECT doc FROM settings WHERE key = ?');
  const write = db.prepare(upsert);
  const del = db.prepare('DELETE FROM settings WHERE key = ?');
  const parse = <T>(key: string): T | null => {
    const row = read.get(key) as { doc: string } | undefined;
    if (!row) return null;
    try { return JSON.parse(row.doc) as T; } catch { return null; }
  };
  const chat = (taskId: string): ChatDoc => parse<ChatDoc>(`chat-approvals:${taskId}`) ?? {};
  const putChat = (taskId: string, d: ChatDoc) => write.run(`chat-approvals:${taskId}`, JSON.stringify(d));
  return {
    commands(taskId) {
      const c = chat(taskId).commands;
      return Array.isArray(c) ? c.filter((x): x is string => typeof x === 'string') : [];
    },
    allowCommand(taskId, command) {
      const prefix = chatCommandPrefix(command);
      if (!prefix) return false;
      const d = chat(taskId);
      const list = (d.commands ?? []).filter((x) => x !== prefix);
      putChat(taskId, { ...d, commands: [...list, prefix].slice(-MAX_COMMANDS) });
      return true;
    },
    removeTask(taskId) { del.run(`chat-approvals:${taskId}`); },
  };
}
