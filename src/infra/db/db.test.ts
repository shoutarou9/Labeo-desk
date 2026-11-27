import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { openDatabase, migrate } from './database';
import { createUnitOfWork, SqliteOutbox } from './unit-of-work';
import { ProjectService } from '../../app/projects/project-service';
import { gitRepoInspector } from '../git/repo-inspector';
import type { Project } from '../../core/types/project';
import type { AbsolutePath, BranchName, IsoTimestamp, ProjectId } from '../../core/types/primitives';
import type { DomainEventEnvelope } from '../../core/types/events';
import { resolveDir } from '../fs/resolve-dir';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-db-test-'));
const opened: { close(): void }[] = [];
afterAll(() => { for (const d of opened) { try { d.close(); } catch { /* already closed */ } } fs.rmSync(tmp, { recursive: true, force: true }); });
const clock = { now: () => new Date().toISOString() as IsoTimestamp };
let n = 0;
const ids = { next: <T extends string>() => `id-${++n}` as T };
const project = (id: string): Project => ({
  id: id as ProjectId, name: id, repoRoot: `D:\\r\\${id}` as AbsolutePath, hasGit: false, defaultBaseBranch: 'main' as BranchName, ruleSetIds: [],
  workspaceSetup: { copyIgnoredFiles: [], setupCommand: null }, preview: { kind: 'none' }, createdAt: clock.now(),
});

describe('database', () => {
  it('migrates once and is idempotent', () => {
    const db = openDatabase(path.join(tmp, 'm.db'));
    expect(migrate(db)).toEqual({ from: 4, to: 4 });
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    db.close();
  });

  it('put is optimistic: insert needs null, update needs the current revision', () => {
    const db = openDatabase(':memory:');
    const uow = createUnitOfWork(db, clock);
    uow.transaction((tx) => {
      expect(tx.projects.put(project('a'), null).ok).toBe(true);
      expect(tx.projects.put(project('a'), null)).toEqual({ ok: false, error: { kind: 'stale' } });
      expect(tx.projects.put({ ...project('a'), name: 'renamed' }, 1).ok).toBe(true);
      expect(tx.projects.put(project('a'), 1)).toEqual({ ok: false, error: { kind: 'stale' } });
      expect(tx.projects.get('a' as ProjectId)?.name).toBe('renamed');
    });
  });

  it('a thrown transaction commits neither state nor events', () => {
    const db = openDatabase(':memory:');
    const uow = createUnitOfWork(db, clock);
    expect(() => uow.transaction((tx) => { tx.projects.put(project('b'), null); tx.appendEvent({ type: 'project.added', projectId: 'b' as ProjectId }); throw new Error('boom'); })).toThrow('boom');
    expect(uow.transaction((tx) => tx.projects.list())).toEqual([]);
    expect(new SqliteOutbox(db).readAfter(0, 10)).toEqual([]);
  });

  it('refuses live-only events in the outbox', () => {
    const uow = createUnitOfWork(openDatabase(':memory:'), clock);
    expect(() => uow.transaction((tx) => tx.appendEvent({ type: 'run.activity', runId: 'r' as never, label: 'x', source: 'agent-stream', step: null }))).toThrow(/live-only/);
  });

  it('outbox consumers replay from their stored offset (at-least-once)', async () => {
    const file = path.join(tmp, 'o.db');
    const db = openDatabase(file);
    const errors: unknown[] = [];
    const outbox = new SqliteOutbox(db, (_c, e) => errors.push(e));
    const uow = createUnitOfWork(db, clock, () => outbox.notify());
    for (const id of ['p1', 'p2', 'p3']) uow.transaction((tx) => { tx.projects.put(project(id), null); tx.appendEvent({ type: 'project.added', projectId: id as ProjectId }); });
    const seen: DomainEventEnvelope[] = [];
    let failOn = 2;
    const unsub = outbox.subscribe('ui', async (e) => { if (e.sequence === failOn) throw new Error('consumer crashed'); seen.push(e); });
    await new Promise((r) => setTimeout(r, 50));
    unsub();
    expect(seen.map((e) => e.sequence)).toEqual([1]);
    expect(errors).toHaveLength(1);
    failOn = -1;
    const again: number[] = [];
    new SqliteOutbox(db).subscribe('ui', async (e) => { again.push(e.sequence); });
    await new Promise((r) => setTimeout(r, 50));
    expect(again).toEqual([2, 3]);
    db.close();
  });
});

describe('crash consistency (M1 done criterion)', () => {
  it('killing the writer mid-transaction never separates a state change from its event', async () => {
    const file = path.join(tmp, 'crash.db');
    const tsx = path.join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const fixture = path.join(process.cwd(), 'src', 'infra', 'db', 'crash-writer.fixture.ts');
    const kills = 12;
    for (let k = 0; k < kills; k++) {
      const child = spawn(process.execPath, [tsx, fixture, file], { stdio: ['ignore', 'pipe', 'inherit'] });
      await new Promise<void>((resolve) => child.stdout.once('data', () => resolve()));
      await new Promise((r) => setTimeout(r, 40 + Math.floor(Math.random() * 160)));
      child.kill(); // TerminateProcess on Windows: no cleanup, no exit handlers
      await new Promise((r) => child.once('exit', r));
    }
    const db = openDatabase(file);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    const projects = (db.prepare('SELECT id FROM projects').all() as { id: string }[]).map((r) => r.id).sort();
    const added = (db.prepare("SELECT json_extract(event, '$.projectId') AS id FROM outbox WHERE type = 'project.added'").all() as { id: string }[]).map((r) => r.id).sort();
    const recovered = (db.prepare("SELECT count(*) AS c FROM outbox WHERE type = 'app.recovered'").get() as { c: number }).c;
    expect(projects.length).toBeGreaterThan(kills); // the writer made progress between kills
    expect(added).toEqual(projects); // every state has its event and every event its state
    expect(recovered).toBe(projects.length);
    db.close();
  });
});

describe('ProjectService with the real git inspector', () => {
  const repo = fs.mkdtempSync(path.join(tmp, 'repo ラベオ '));
  execFileSync('git', ['init', '-q', '-b', 'trunk'], { cwd: repo });
  const svcDb = openDatabase(path.join(tmp, 'svc.db'));
  opened.push(svcDb);
  const svc = () => new ProjectService({ uow: createUnitOfWork(svcDb, clock), repos: gitRepoInspector, clock, ids, folders: { resolveDir } });

  it('adds the picked folder (detects git), and refuses duplicates', async () => {
    const first = await svc().add(repo);
    expect(first.ok && first.value.hasGit).toBe(true);
    expect(first.ok && first.value.defaultBaseBranch).toBe('trunk');
    expect(first.ok && first.value.repoRoot.toLowerCase()).toBe(fs.realpathSync.native(repo).toLowerCase());
    const again = await svc().add(repo.toUpperCase());
    expect(again.ok ? 'added' : again.error.kind).toBe('already-added');
    expect(svc().list().map((p) => p.name)).toEqual([path.basename(repo)]);
  });
  it('adds a plain folder (no git) and refuses missing ones', async () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-plain-'));
    const added = await svc().add(plain);
    expect(added.ok && added.value.hasGit).toBe(false);
    expect(await svc().add(path.join(plain, 'nope'))).toEqual({ ok: false, error: { kind: 'not-found' } });
    fs.rmSync(plain, { recursive: true, force: true });
  });
});
