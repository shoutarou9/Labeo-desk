import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCheckpointStore } from './checkpoint-store';
import type { AbsolutePath, RunId, TaskId } from '../../core/types/primitives';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-ckpt-'));
afterEach(() => { /* keep for parallel; cleaned at process end */ });

describe('CheckpointStore', () => {
  it('saves originals before write, lists changes, restores a created file by deleting it', async () => {
    const root = fs.mkdtempSync(path.join(tmp, 'proj-'));
    const store = createCheckpointStore({ root: path.join(tmp, 'ckpt') });
    const taskId = 't1' as TaskId;
    const turnId = await store.beginTurn(taskId, 'r1' as RunId, root as AbsolutePath);
    await store.beforeWrite(taskId, turnId, root as AbsolutePath, 'new.txt');
    fs.writeFileSync(path.join(root, 'new.txt'), 'hello\n');
    const turn = await store.endTurn(taskId, turnId, root as AbsolutePath);
    expect(turn?.files.some((f) => f.path === 'new.txt')).toBe(true);
    expect(store.fileDiff(taskId, turnId, root as AbsolutePath, 'new.txt')).toContain('+hello');
    const r = await store.restoreFrom(taskId, turnId, root as AbsolutePath);
    expect(r.restored).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(root, 'new.txt'))).toBe(false);
  });

  it('restores a modified file from its blob', async () => {
    const root = fs.mkdtempSync(path.join(tmp, 'proj2-'));
    fs.writeFileSync(path.join(root, 'a.txt'), 'before\n');
    const store = createCheckpointStore({ root: path.join(tmp, 'ckpt2') });
    const taskId = 't2' as TaskId;
    const turnId = await store.beginTurn(taskId, 'r2' as RunId, root as AbsolutePath);
    await store.beforeWrite(taskId, turnId, root as AbsolutePath, 'a.txt');
    fs.writeFileSync(path.join(root, 'a.txt'), 'after\n');
    await store.endTurn(taskId, turnId, root as AbsolutePath);
    await store.restoreFrom(taskId, turnId, root as AbsolutePath);
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('before\n');
  });

  it('Undo all restores every file of the turn; per-file Undo restores only that file', async () => {
    const root = fs.mkdtempSync(path.join(tmp, 'proj3-')) as AbsolutePath;
    fs.writeFileSync(path.join(root, 'a.txt'), 'a0');
    fs.writeFileSync(path.join(root, 'b.txt'), 'b0');
    const store = createCheckpointStore({ root: path.join(tmp, 'ckpt3') });
    const taskId = 't3' as TaskId;
    const write = async (turnId: string, rel: string, text: string) => { await store.beforeWrite(taskId, turnId, root, rel); fs.writeFileSync(path.join(root, rel), text); };
    let turnId = await store.beginTurn(taskId, 'r3' as RunId, root);
    await write(turnId, 'a.txt', 'a1'); await write(turnId, 'b.txt', 'b1'); await write(turnId, 'new.txt', 'n');
    await store.endTurn(taskId, turnId, root);
    const one = await store.restoreFile(taskId, turnId, root, 'a.txt');
    expect(one.restored).toBe(1);
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('a0');
    expect(fs.readFileSync(path.join(root, 'b.txt'), 'utf8')).toBe('b1');
    expect(await store.restoreFile(taskId, turnId, root, '../escape.txt')).toEqual({ restored: 0, skipped: [] });

    turnId = await store.beginTurn(taskId, 'r4' as RunId, root);
    await write(turnId, 'a.txt', 'a2'); await write(turnId, 'b.txt', 'b2'); await write(turnId, 'new2.txt', 'n');
    await store.endTurn(taskId, turnId, root);
    await store.restoreFrom(taskId, turnId, root);
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('a0');
    expect(fs.readFileSync(path.join(root, 'b.txt'), 'utf8')).toBe('b1');
    expect(fs.existsSync(path.join(root, 'new2.txt'))).toBe(false);
  });
});
