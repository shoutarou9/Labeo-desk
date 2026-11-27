// The removed goal feature left rows in the settings table. Migration 4 deletes exactly those rows, once, and leaves
// chats, projects, other settings and usage records alone.
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrate } from './database';
import { MIGRATIONS } from './migrations';

/** A database as Labeo left it before migration 4, with goal rows next to ordinary data. */
function legacyDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const m of MIGRATIONS.filter((x) => x.version <= 3)) {
    db.exec(m.sql);
    db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(m.version, '2026-01-01T00:00:00.000Z');
  }
  const put = db.prepare('INSERT INTO settings (key, doc) VALUES (?, ?)');
  put.run('project-goal:p1', '{"goal":"Ship it"}');
  put.run('chat-goal:c1', '{"goal":"Old per-chat"}');
  put.run('project-vision:p1', '{"vision":"Calm"}');
  put.run('labeo-chat:c1', '{"id":"c1","projectId":"p1","title":"Chat","entries":[]}');
  put.run('agent-roles', '{}');
  put.run('ui-prefs', '{"theme":"dark"}');
  // Keys that only look similar stay: the match is on the exact prefixes.
  put.run('my-project-goal:x', '{}');
  db.prepare('INSERT INTO projects (id, revision, repo_root_key, doc) VALUES (?, ?, ?, ?)').run('p1', 1, 'd:\\r\\p1', '{"id":"p1"}');
  db.prepare('INSERT INTO usage_log (id, run_id, at, agent_id, model, chat_id, session_ref, cumulative, doc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('u1', 'r1', '2026-01-01T00:00:00.000Z', 'claude-code', 'm', 'c1', null, null, '{}');
  return db;
}

const keys = (db: Database.Database) => (db.prepare('SELECT key FROM settings ORDER BY key').all() as { key: string }[]).map((r) => r.key);

describe('goal data cleanup (migration 4)', () => {
  it('removes project goals, per-chat goals and project visions, and keeps everything else', () => {
    const db = legacyDb();
    expect(migrate(db)).toEqual({ from: 3, to: 4 });
    expect(keys(db)).toEqual(['agent-roles', 'labeo-chat:c1', 'my-project-goal:x', 'ui-prefs']);
    expect(db.prepare('SELECT COUNT(*) AS n FROM projects').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM usage_log').get()).toEqual({ n: 1 });
    expect((db.prepare("SELECT doc FROM settings WHERE key = 'labeo-chat:c1'").get() as { doc: string }).doc).toContain('"title":"Chat"');
    db.close();
  });

  it('is safe to run twice', () => {
    const db = legacyDb();
    migrate(db);
    const after = keys(db);
    // A second start: the migration is recorded, nothing runs.
    expect(migrate(db)).toEqual({ from: 4, to: 4 });
    // Even running the statement itself again changes nothing.
    db.exec(MIGRATIONS.find((m) => m.version === 4)!.sql);
    expect(keys(db)).toEqual(after);
    expect(db.prepare('SELECT COUNT(*) AS n FROM projects').get()).toEqual({ n: 1 });
    db.close();
  });
});
