import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from './database';
import { createRecentFoldersStore, isLooseRoot, recentWithoutLoose } from './recent-folders-store';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-recent-'));
  dirs.push(d);
  return d;
}

describe('recent folders store', () => {
  it('records most-recent first, dedupes, caps at 10, and marks missing paths disabled', () => {
    const root = tmp();
    const a = path.join(root, 'a');
    const b = path.join(root, 'b');
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    const db = openDatabase(path.join(root, 'db.sqlite'));
    const store = createRecentFoldersStore(db);

    store.record(a);
    store.record(b);
    store.record(a);
    expect(store.list().map((x) => x.path)).toEqual([a, b]);
    expect(store.list()[0]?.exists).toBe(true);

    fs.rmSync(a, { recursive: true, force: true });
    expect(store.list().find((x) => x.path === a)?.exists).toBe(false);

    for (let i = 0; i < 12; i++) {
      const p = path.join(root, `f${i}`);
      fs.mkdirSync(p);
      store.record(p);
    }
    expect(store.list()).toHaveLength(10);
    expect(store.list().some((x) => x.path === a)).toBe(false);

    store.clear();
    expect(store.list()).toEqual([]);
    db.close();
  });

  it('hides the chats project from the recent list', () => {
    const chats = { loose: true as const, repoRoot: 'C:\\Labeo\\chats' };
    const recent = [
      { path: 'C:\\Labeo\\chats', label: 'chats', exists: true },
      { path: 'C:\\shop', label: 'shop', exists: true },
    ];
    expect(recentWithoutLoose([chats], recent).map((f) => f.path)).toEqual(['C:\\shop']);
    expect(isLooseRoot([chats], 'c:/labeo/chats')).toBe(true);
    expect(isLooseRoot([chats], 'C:\\shop')).toBe(false);
  });
});
