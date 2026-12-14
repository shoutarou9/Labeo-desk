// Rev 16 in main, zero cost: the sidebar's organisation commands and the workspace preferences, through the real IPC
// handlers (zod-checked) over SQLite. They never change a task's state and survive a restart. Delete removes the chat
// from Labeo (a queued one is cancelled first) and never touches the project folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { composeHeadless } from './headless';
import { buildHandlers, type UiPorts } from './ipc-handlers';
import { dispatch, type Channel, type RequestOf } from '../shared/ipc/contract';
import { createFakeAdapter } from '../adapters/fake/fake-adapter';
import { FAKE_AGENT, SUPERVISOR, TSX_RUNNER } from '../infra/process/test-host.test-util';
import type { AgentId, TaskId } from '../core/types/primitives';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'labeo rev16 ')));
afterAll(async () => { for (let i = 0; i < 40; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); } } });
const enc = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
const FAKE = 'fake-live' as AgentId;
const UI: UiPorts = { version: '0', locale: 'en', testAgents: true, pickFolder: async () => null, pickCreateParent: async () => null, pickFiles: async () => [], pickProjectFiles: async () => [], openPath: async () => true, openExternal: async () => true };

function open(dataRoot: string) {
  const a = composeHeadless({
    dataRoot, supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, graceMs: 1000, autoSchedule: false, maxRunsTotal: 0, // nothing runs: states stay as created
    adapters: () => [createFakeAdapter({ profile: 'live', graceMs: 1000 })], knownExecutables: { 'fake-agent': FAKE_AGENT },
  });
  const h = buildHandlers(a, UI);
  const ipc = async <C extends Channel>(c: C, req: RequestOf<C>) => dispatch(h, c, req);
  return { a, ipc };
}

describe('Rev 16: sidebar organisation and workspace preferences', () => {
  it('pin, snooze, settle, mark unread, rename and delete; state untouched; persisted; delete removes the chat from Labeo, never the project', async () => {
    const data = path.join(tmp, 'data');
    const r = path.join(tmp, 'repo');
    fs.mkdirSync(r);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: r });
    let { a, ipc } = open(data);
    const p = await a.projects.add(r);
    if (!p.ok) throw new Error('add failed');
    const mk = (start: boolean) => { const c = a.taskView.create({ projectId: p.value.id, agentId: FAKE, title: '', instruction: 'Do it', ruleSetIds: [], start }); if (!c.ok) throw new Error('create'); return c.value; };
    const draft = mk(false);
    const queued = mk(true); // no scheduler: stays queued
    const row = (id: TaskId) => a.taskView.list().find((x) => x.id === id)!;
    expect(row(draft)).toMatchObject({ agentMark: 'generic', pinned: false, snoozedUntil: null, settledAt: null, unread: false });

    expect(await ipc('tasks:pin', { taskId: draft, pinned: true })).toMatchObject({ ok: true, value: true });
    const until = new Date(Date.now() + 3_600_000).toISOString();
    expect(await ipc('tasks:snooze', { taskId: queued, until })).toMatchObject({ ok: true, value: true });
    expect(row(queued).snoozedUntil).toBe(until);
    expect(await ipc('tasks:settle', { taskId: queued, settled: true })).toMatchObject({ ok: true, value: true });
    expect(row(queued)).toMatchObject({ snoozedUntil: null }); // settling ends a snooze
    expect(row(queued).settledAt).not.toBeNull();
    expect(await ipc('tasks:mark-unread', { taskId: draft })).toMatchObject({ ok: true, value: true });
    expect(row(draft).unread).toBe(true);
    expect(await ipc('tasks:rename', { taskId: draft, title: '  Checkout page  ' })).toMatchObject({ ok: true, value: true });
    expect(row(draft).title).toBe('Checkout page');
    // The rename is an outbox event, so every open view refreshes; nothing else in the list is one.
    const types = (a.db.prepare('SELECT type FROM outbox ORDER BY sequence').all() as { type: string }[]).map((x) => x.type);
    expect(types.filter((x) => x === 'task.renamed')).toHaveLength(1);
    expect(types.filter((x) => x === 'task.transitioned')).toHaveLength(0);
    // Invalid input never reaches a handler.
    expect(await ipc('tasks:rename', { taskId: draft, title: '   ' })).toMatchObject({ ok: false, error: { kind: 'invalid-request' } });
    expect(await ipc('tasks:snooze', { taskId: draft, until: 'tomorrow' as never })).toMatchObject({ ok: false, error: { kind: 'invalid-request' } });
    expect(await ipc('tasks:pin', { taskId: 'nope', pinned: true })).toMatchObject({ ok: true, value: false });
    // None of it changed a task's state.
    expect([row(draft).status, row(queued).status]).toEqual(['draft', 'queued']);

    // Opening the task clears "mark as unread".
    expect(await ipc('tasks:mark-seen', { taskId: draft })).toMatchObject({ ok: true });
    expect(row(draft).unread).toBe(false);

    // Restart: everything is still there.
    a.close();
    ({ a, ipc } = open(data));
    expect(row(draft)).toMatchObject({ title: 'Checkout page', pinned: true });
    expect(row(queued).settledAt).not.toBeNull();

    // Delete: any chat (a queued one is cancelled first); the record is gone; the project folder is untouched.
    fs.writeFileSync(path.join(r, 'keep.txt'), 'mine');
    const before = fs.readdirSync(r).sort();
    expect(await ipc('tasks:delete', { taskId: draft })).toMatchObject({ ok: true, value: true });
    expect(a.taskView.list().map((x) => x.id)).toEqual([queued]);
    expect(a.taskView.get(draft)).toBeNull();
    expect(await ipc('tasks:delete', { taskId: queued })).toMatchObject({ ok: true, value: true });
    expect(a.taskView.list()).toEqual([]);
    expect(fs.readdirSync(r).sort()).toEqual(before);
    expect(fs.readFileSync(path.join(r, 'keep.txt'), 'utf8')).toBe('mine');
    a.close();
  });

  it('workspace preferences: dark by default, saved and read back; out-of-range values refused', async () => {
    const data = path.join(tmp, 'prefs');
    let { a, ipc } = open(data);
    expect(await ipc('ui:prefs', {})).toMatchObject({ ok: true, value: { theme: 'dark', chatWidth: 380, chatHidden: false, lastProjectId: null } });
    const next = { theme: 'light' as const, chatWidth: 420, chatHidden: true, lastProjectId: null };
    expect(await ipc('ui:set-prefs', next)).toMatchObject({ ok: true, value: true });
    expect(await ipc('ui:set-prefs', { ...next, chatWidth: 100 })).toMatchObject({ ok: false, error: { kind: 'invalid-request' } });
    a.close();
    ({ a, ipc } = open(data));
    expect(await ipc('ui:prefs', {})).toMatchObject({ ok: true, value: next });
    a.close();
  });

  it('preferences saved by an older version (the removed left sidebar) still read, and save again', async () => {
    const data = path.join(tmp, 'prefs-legacy');
    const { a, ipc } = open(data);
    a.uiPrefs.set({ theme: 'light', groupByProject: true, sidebarWidth: 300, sidebarCollapsed: true, closedSections: ['settled'], lastProjectId: null } as never);
    const r = await ipc('ui:prefs', {});
    expect(r).toEqual({ ok: true, value: { theme: 'light', chatWidth: 380, chatHidden: false, lastProjectId: null } });
    // What the window sends back (the read value plus a change) passes the strict schema.
    expect(await ipc('ui:set-prefs', { ...(r as { value: { theme: 'light'; chatWidth: number; chatHidden: boolean; lastProjectId: null } }).value, chatHidden: true })).toMatchObject({ ok: true });
    a.close();
  });
});
