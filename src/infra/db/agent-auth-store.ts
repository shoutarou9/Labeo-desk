import type { Db } from './database';
import type { AgentAuthStore } from '../../core/types/ports';
import type { AgentUserConfig } from '../../core/types/settings';

/** `AgentAuthStore` in the settings table (key `agent-auth:<agentId>`). Holds refs and expiry, never a key. */
export function createAgentAuthStore(db: Db): AgentAuthStore {
  return {
    get(agentId) {
      const row = db.prepare('SELECT doc FROM settings WHERE key = ?').get(`agent-auth:${agentId}`) as { doc: string } | undefined;
      return row ? (JSON.parse(row.doc) as AgentUserConfig['auth']) : null;
    },
    put(agentId, auth) {
      db.prepare('INSERT INTO settings (key, doc) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET doc = excluded.doc').run(`agent-auth:${agentId}`, JSON.stringify(auth));
    },
  };
}
