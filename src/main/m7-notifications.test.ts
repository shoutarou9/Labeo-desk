// M7 notifications at zero cost, on the real composition (supervisor, git, SQLite, outbox) with the fake agent and the
// Claude replay CLI. Notifications live in the in-app inbox only: Labeo never shows a desktop (OS) notification. The
// Electron shell (tray, taskbar overlay) runs against a mocked `electron` module so the test can prove that.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { composeHeadless, type NotifyShell } from './headless';
import { createNotifyShell } from './notify-shell';
import { createFakeAdapter } from '../adapters/fake/fake-adapter';
import { createClaudeCodeAdapter, CLAUDE_AGENT_ID } from '../adapters/claude-code';
import { REPLAY_CLI } from '../adapters/claude-code/harness.test-util';
import { FAKE_AGENT, SUPERVISOR, TSX_LOADER, TSX_RUNNER, waitFor } from '../infra/process/test-host.test-util';
import type { NotificationCounts } from '../core/types/notification';
import type { DomainEventEnvelope } from '../core/types/events';
import type { AgentId, TaskId } from '../core/types/primitives';

// A stand-in for Electron: any desktop notification Labeo tried to create or show would be recorded here.
const electron = vi.hoisted(() => {
  const created: unknown[] = [];
  const shown: unknown[] = [];
  class Notification {
    static isSupported = () => true;
    static handleActivation = () => {};
    constructor(o: unknown) { created.push(o); }
    on() { return this; }
    show() { shown.push(this); }
    close() {}
  }
  class Tray { on() {} setToolTip() {} setImage() {} setContextMenu() {} destroy() {} }
  return {
    created, shown,
    module: {
      Notification, Tray, BrowserWindow: class {},
      Menu: { buildFromTemplate: (t: unknown) => t },
      nativeImage: { createFromBitmap: () => ({}) },
    },
  };
});
vi.mock('electron', () => electron.module);

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'labeo m7 ラベオ ')));
afterAll(async () => { for (let i = 0; i < 40; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); } } }, 30_000);
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const enc = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
const FAKE = 'fake-live' as AgentId;
const KEY = 'sk-fake-m7-key-0123456789abcdef';
let n = 0;
const dir = (label: string) => { const d = path.join(tmp, `${label}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
function repo(): string {
  const r = dir('repo');
  g(r, 'init', '-q', '-b', 'main'); g(r, 'config', 'user.name', 'Aiko'); g(r, 'config', 'user.email', 'aiko@example.com');
  fs.writeFileSync(path.join(r, 'README.md'), '# app\n'); g(r, 'add', '-A'); g(r, 'commit', '-q', '-m', 'init');
  return r;
}

function recordingShell() {
  const counts: NotificationCounts[] = [];
  const shell: NotifyShell = { onChange: (c) => { counts.push(c); } };
  return { counts, shell };
}

function labeo(dataRoot = dir('data'), extra: Partial<Parameters<typeof composeHeadless>[0]> = {}) {
  const rec = recordingShell();
  const a = composeHeadless({
    dataRoot, supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, graceMs: 2000, autoSchedule: true,
    adapters: () => [createFakeAdapter({ profile: 'live', graceMs: 1000 }), createClaudeCodeAdapter({ graceMs: 2000 })],
    knownExecutables: { 'fake-agent': FAKE_AGENT, claude: REPLAY_CLI }, notify: rec.shell, ...extra,
  });
  return { a, ...rec };
}
async function setup(a: ReturnType<typeof labeo>['a'], agentId: AgentId = FAKE) {
  await a.setApiKey(agentId, KEY);
  await a.agentPanel.refresh(agentId);
  const p = await a.projects.add(repo());
  if (!p.ok) throw new Error('add failed');
  return p.value.id;
}
const create = async (a: ReturnType<typeof labeo>['a'], projectId: string, instruction: string, title = '', agentId: AgentId = FAKE) => {
  const r = await a.taskView.create({ projectId: projectId as never, agentId, title, instruction, ruleSetIds: [], start: true });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
};
const statusOf = (a: ReturnType<typeof labeo>['a'], id: TaskId) => a.taskView.get(id)?.task.state.status;

describe('M7 notifications (in-app inbox only)', () => {
  it('finishing a run sends no OS notification: the inbox gets the result, the Electron shell only updates counts', async () => {
    const sent: { channel: string; payload: unknown }[] = [];
    const win = {
      isDestroyed: () => false, isFocused: () => false, isVisible: () => true, isMinimized: () => false,
      setOverlayIcon: () => {}, flashFrame: () => {}, restore: () => {}, show: () => {}, focus: () => {},
      webContents: { send: (channel: string, payload: unknown) => { sent.push({ channel, payload }); } },
    };
    const desktop = createNotifyShell({ window: () => win as never, trayIcon: {} as never });
    desktop.startTray(() => {});
    const a = composeHeadless({
      dataRoot: dir('data'), supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, graceMs: 2000, autoSchedule: true,
      adapters: () => [createFakeAdapter({ profile: 'live', graceMs: 1000 })], knownExecutables: { 'fake-agent': FAKE_AGENT }, notify: desktop.shell,
    });
    const projectId = await setup(a as never);
    const id = await a.taskView.create({ projectId: projectId as never, agentId: FAKE, title: 'Finish me', instruction: 'scenario:simple', ruleSetIds: [], start: true });
    if (!id.ok) throw new Error('create');
    await a.scheduler.idle();
    expect(await waitFor(() => a.notifications.list().some((x) => x.kind === 'done'), 10_000)).toBe(true);
    expect(a.taskView.get(id.value)?.task.state.status).toBe('review');
    expect(a.notifications.list()[0]).toMatchObject({ taskId: id.value, kind: 'done', title: 'Finish me is ready to review', readAt: null });
    // No desktop notification was created or shown, and nothing but count updates reached the window.
    expect(electron.created).toHaveLength(0);
    expect(electron.shown).toHaveLength(0);
    expect(sent.length).toBeGreaterThan(0);
    expect(new Set(sent.map((x) => x.channel))).toEqual(new Set(['labeo:notifications']));
    // The service has no toast API left.
    for (const k of ['act', 'flushAll', 'showMissed', 'prefs', 'setPrefs']) expect(k in a.notifications).toBe(false);
    desktop.destroy();
    a.close();
  });

  it('a permission prompt → one inbox entry and counts; answering it continues the run; then "ready to review"', async () => {
    const { a, counts } = labeo();
    const projectId = await setup(a);
    const id = await create(a, projectId, 'scenario:approval', 'Add login page');
    expect(await waitFor(() => a.notifications.list().length === 1, 20_000)).toBe(true);
    expect(a.notifications.list()[0]).toMatchObject({ taskId: id, kind: 'decision', title: 'Add login page needs you', focus: 'decision' });
    expect(a.notifications.list()[0]?.body).toMatch(/^Wants to run: /);
    expect(a.notifications.counts()).toMatchObject({ unread: 1, tasksNeedingYou: 1 });
    expect(counts.at(-1)).toMatchObject({ tasksNeedingYou: 1 });
    const d = a.taskView.get(id)!.decisions[0]!;
    expect(await a.taskView.answer(d.id, { kind: 'permission', allow: true })).toBe(true);
    await a.scheduler.idle();
    expect(statusOf(a, id)).toBe('review');
    expect(await waitFor(() => a.notifications.list().length === 2, 10_000)).toBe(true);
    expect(a.notifications.list()[0]).toMatchObject({ kind: 'done', title: 'Add login page is ready to review', focus: 'result' });
    a.notifications.markTaskRead(id);
    expect(a.notifications.counts().unread).toBe(0);
    a.close();
  });

  it('repeated status events for the same question never make a second inbox entry', async () => {
    const { a } = labeo();
    const projectId = await setup(a);
    const seen: DomainEventEnvelope[] = [];
    a.outbox.subscribe('test-capture', async (env) => { seen.push(env); });
    const id = await create(a, projectId, 'scenario:approval');
    expect(await waitFor(() => a.notifications.list().length === 1, 20_000)).toBe(true);
    const asked = seen.find((e) => e.event.type === 'task.transitioned' && e.event.to.status === 'needs-decision')!;
    for (let i = 0; i < 3; i++) await a.notifications.handle(i === 0 ? asked : { ...asked, id: `${asked.id}-again-${i}` as never });
    expect(a.notifications.list().filter((x) => x.kind === 'decision')).toHaveLength(1);
    await a.taskView.answer(a.taskView.get(id)!.decisions[0]!.id, { kind: 'permission', allow: false });
    await a.scheduler.idle();
    a.close();
  });

  it('run stopped by recovery: the inbox gets the stop and its recovery decision', async () => {
    const data = dir('data');
    const r = repo();
    const standin = path.join(process.cwd(), 'src', 'main', 'labeo-standin.fixture.ts');
    const p = spawn(process.execPath, ['--import', TSX_LOADER, standin, 'run', data, r, 'scenario:hang-with-tree', 'running'], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    await new Promise<void>((resolve, reject) => { p.stdout.on('data', (d: Buffer) => { out += d.toString(); if (out.includes('PAUSED')) resolve(); }); p.once('exit', () => reject(new Error(out))); });
    p.kill();
    await new Promise((x) => p.once('exit', x));
    const { a } = labeo(data);
    await a.recovery.recover();
    expect(await waitFor(() => a.notifications.list().length === 2, 10_000)).toBe(true);
    expect(a.notifications.list().map((x) => x.kind).sort()).toEqual(['decision', 'recovered']);
    a.close();
  });

  it('a replayed outbox makes no duplicates; a database from before M7 does not notify about its old history', async () => {
    const data = dir('data');
    let l = labeo(data);
    const projectId = await setup(l.a);
    await create(l.a, projectId, 'scenario:simple', 'First');
    await create(l.a, projectId, 'scenario:crash', 'Second');
    await l.a.scheduler.idle();
    expect(await waitFor(() => l.a.notifications.list().length === 2, 10_000)).toBe(true);
    l.a.close();

    l = labeo(data);
    l.a.db.prepare("UPDATE outbox_consumers SET last_sequence = 0 WHERE consumer_id = 'notify'").run();
    l.a.outbox.notify();
    await new Promise((r) => setTimeout(r, 300));
    expect(l.a.notifications.list()).toHaveLength(2);
    l.a.db.prepare('DELETE FROM notifications').run();
    l.a.db.prepare("DELETE FROM outbox_consumers WHERE consumer_id = 'notify'").run();
    l.a.close();

    l = labeo(data);
    await new Promise((r) => setTimeout(r, 300));
    expect(l.a.notifications.list()).toHaveLength(0);
    l.a.close();
  });

  it('privacy: inbox text has the task name and a short redacted line: no key, token, email or path outside the task folder', async () => {
    const { a } = labeo();
    const projectId = await setup(a);
    const email = 'aiko@example.com';
    const secretPath = path.join(os.homedir(), 'secret-plans', 'deal.txt');
    const id = await create(a, projectId, 'scenario:approval', `Use ${KEY} for ${email} ${secretPath}`);
    expect(await waitFor(() => a.notifications.list().length === 1, 20_000)).toBe(true);
    const text = JSON.stringify(a.notifications.list());
    for (const bad of [KEY, email, os.homedir(), 'secret-plans']) expect(text).not.toContain(bad.replace(/\\/g, '\\\\'));
    const [rec] = a.notifications.list();
    expect(rec!.title.length).toBeLessThanOrEqual(40);
    expect(rec!.body.length).toBeLessThanOrEqual(90);
    expect(rec!.title).toMatch(/…? needs you$/);
    await a.taskView.answer(a.taskView.get(id)!.decisions[0]!.id, { kind: 'permission', allow: false });
    await a.scheduler.idle();
    a.close();
  });
});
