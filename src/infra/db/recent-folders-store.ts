// Recently opened project folders (File → Open recent). Paths only — never file contents.
import fs from 'node:fs';
import type { RecentFolder, RecentFoldersStore } from '../../core/types/ports';
import type { Db } from './database';

export type { RecentFolder, RecentFoldersStore };

const KEY = 'recent-folders';
const MAX = 10;
const upsert = 'INSERT INTO settings (key, doc) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET doc = excluded.doc';

function baseName(p: string): string {
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
}

function norm(p: string): string {
  return p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

function readPaths(db: Db): string[] {
  const row = db.prepare('SELECT doc FROM settings WHERE key = ?').get(KEY) as { doc: string } | undefined;
  if (!row) return [];
  try {
    const raw = JSON.parse(row.doc) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, MAX);
  } catch {
    return [];
  }
}

function existsDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Drops the no-folder chats project from File → Open recent. */
export function recentWithoutLoose(projects: readonly { readonly loose?: true; readonly repoRoot: string }[], recent: readonly RecentFolder[]): readonly RecentFolder[] {
  const skip = new Set(projects.filter((p) => p.loose).map((p) => norm(p.repoRoot)));
  return skip.size === 0 ? recent : recent.filter((f) => !skip.has(norm(f.path)));
}

export function isLooseRoot(projects: readonly { readonly loose?: true; readonly repoRoot: string }[], folder: string): boolean {
  return projects.some((p) => p.loose && norm(p.repoRoot) === norm(folder));
}

export function createRecentFoldersStore(db: Db): RecentFoldersStore {
  const write = db.prepare(upsert);
  return {
    list() {
      return readPaths(db).map((path) => ({ path, label: baseName(path), exists: existsDir(path) }));
    },
    record(path: string) {
      const next = [path, ...readPaths(db).filter((p) => norm(p) !== norm(path))].slice(0, MAX);
      write.run(KEY, JSON.stringify(next));
    },
    clear() {
      write.run(KEY, JSON.stringify([]));
    },
  };
}
