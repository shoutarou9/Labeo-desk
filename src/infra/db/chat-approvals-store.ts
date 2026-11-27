// Per-chat approvals (key `chat-approvals:<taskId>`): the chat's mode and its "Allow for this chat" command prefixes.
// Per project (key `project-edit-mode:<projectId>`): the mode last picked there, the default for its new chats.
// Settings table only; never a task, run or decision. Holds commands, never their output or any secret.
import type { Db } from './database';
import { chatCommandPrefix, isEditMode, type EditMode } from '../../core/policy/approvals';

const upsert = 'INSERT INTO settings (key, doc) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET doc = excluded.doc';
const MAX_COMMANDS = 100;

interface ChatDoc { readonly mode?: EditMode; readonly commands?: readonly string[] }

export interface ChatApprovalsStore {
  /** The chat's own mode, else its project's last pick, else `fallback` (Settings → Agents default). */
  modeFor(taskId: string, projectId: string, fallback: EditMode): EditMode;
  /** Sets the chat's mode and remembers it for the project's new chats. */
  setMode(taskId: string, projectId: string, mode: EditMode): void;
  /** Sets a new chat's own mode (the Settings default at creation) without touching the project's remembered mode. */
  pinMode(taskId: string, mode: EditMode): void;
  projectMode(projectId: string): EditMode | null;
  setProjectMode(projectId: string, mode: EditMode): void;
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
  const projectMode = (projectId: string): EditMode | null => {
    const m = parse<{ mode?: unknown }>(`project-edit-mode:${projectId}`)?.mode;
    return isEditMode(m) ? m : null;
  };
  const setProjectMode = (projectId: string, mode: EditMode) => write.run(`project-edit-mode:${projectId}`, JSON.stringify({ mode }));
  return {
    modeFor(taskId, projectId, fallback) {
      const m = chat(taskId).mode;
      return isEditMode(m) ? m : projectMode(projectId) ?? fallback;
    },
    setMode(taskId, projectId, mode) {
      putChat(taskId, { ...chat(taskId), mode });
      setProjectMode(projectId, mode);
    },
    pinMode(taskId, mode) { putChat(taskId, { ...chat(taskId), mode }); },
    projectMode,
    setProjectMode,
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
