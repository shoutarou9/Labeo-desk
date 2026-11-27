/**
 * Schema migrations, applied in order at startup. Never edit a shipped migration; add a new one.
 * Entities are stored as JSON documents (`doc`) with the columns queries need pulled out next to them.
 * `revision` is the repository's optimistic-concurrency counter.
 */
export const MIGRATIONS: readonly { readonly version: number; readonly sql: string }[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE projects (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, repo_root_key TEXT NOT NULL UNIQUE, doc TEXT NOT NULL);
      CREATE TABLE tasks (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id), status TEXT NOT NULL, doc TEXT NOT NULL);
      CREATE INDEX tasks_project ON tasks(project_id);
      CREATE INDEX tasks_status ON tasks(status);
      CREATE TABLE runs (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, task_id TEXT NOT NULL REFERENCES tasks(id), status TEXT NOT NULL, doc TEXT NOT NULL);
      CREATE INDEX runs_status ON runs(status);
      CREATE TABLE workspaces (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, doc TEXT NOT NULL);
      CREATE TABLE change_sets (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, doc TEXT NOT NULL);
      CREATE TABLE decisions (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, state TEXT NOT NULL, doc TEXT NOT NULL);
      CREATE INDEX decisions_state ON decisions(state);
      CREATE TABLE rule_sets (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, doc TEXT NOT NULL);
      CREATE TABLE explanations (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, task_id TEXT NOT NULL, doc TEXT NOT NULL);
      CREATE INDEX explanations_task ON explanations(task_id);
      CREATE TABLE outbox (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, type TEXT NOT NULL, event TEXT NOT NULL);
      CREATE TABLE outbox_consumers (consumer_id TEXT PRIMARY KEY, last_sequence INTEGER NOT NULL);
      CREATE TABLE secrets (ref TEXT PRIMARY KEY, label TEXT NOT NULL, blob BLOB NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE settings (key TEXT PRIMARY KEY, doc TEXT NOT NULL);
    `,
  },
  {
    // M7: notifications (inbox, unread badges, toast status). `source_key` is the outbox event (or reminder) a
    // notification came from: unique, so a replayed event never makes a second one.
    version: 2,
    sql: `
      CREATE TABLE notifications (
        id TEXT PRIMARY KEY, source_key TEXT NOT NULL UNIQUE, task_id TEXT NOT NULL, created_at TEXT NOT NULL,
        read_at TEXT, toast TEXT NOT NULL, doc TEXT NOT NULL
      );
      CREATE INDEX notifications_task ON notifications(task_id);
      CREATE INDEX notifications_unread ON notifications(read_at);
      CREATE INDEX notifications_toast ON notifications(toast);
    `,
  },
  {
    // Usage log (Settings → Agents usage overview): one row per run and model. Counts, ids and the chat title only.
    // `session_ref` + `cumulative` keep the SDK's session-cumulative reading, so the next run of that session stores a difference.
    version: 3,
    sql: `
      CREATE TABLE usage_log (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, at TEXT NOT NULL, agent_id TEXT NOT NULL, model TEXT NOT NULL, chat_id TEXT NOT NULL,
        session_ref TEXT, cumulative TEXT, doc TEXT NOT NULL
      );
      CREATE INDEX usage_log_at ON usage_log(at);
      CREATE INDEX usage_log_session ON usage_log(agent_id, session_ref, model);
    `,
  },
  {
    // One-time cleanup of the removed goal feature: deletes only its settings rows (project goals, older per-chat
    // goals, project visions). No other table or key is touched; running the statement again changes nothing.
    version: 4,
    sql: `
      DELETE FROM settings
      WHERE substr(key, 1, 13) = 'project-goal:' OR substr(key, 1, 10) = 'chat-goal:' OR substr(key, 1, 15) = 'project-vision:';
    `,
  },
];
