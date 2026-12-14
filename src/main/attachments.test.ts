// Chat attachments end to end at zero cost (fake agent, real supervisor, SQLite, files): staged → sent with the
// first message or a follow-up → copied into runs/<runId>/attachments/ → only the relative path in activity.jsonl →
// a restarted Labeo on the same data folder shows the same attachments (and serves the image for the bubble).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { composeHeadless } from './headless';
import { buildHandlers, type UiPorts } from './ipc-handlers';
import { dispatch } from '../shared/ipc/contract';
import { createFakeAdapter } from '../adapters/fake/fake-adapter';
import { FAKE_AGENT, SUPERVISOR, TSX_RUNNER } from '../infra/process/test-host.test-util';
import { ATTACH_MAX_BYTES } from '../shared/attachments';
import type { AgentId, RunId, TaskId } from '../core/types/primitives';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'labeo attach ラベオ ')));
afterAll(async () => { for (let i = 0; i < 40; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); } } });
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const enc = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
const FAKE = 'fake-live' as AgentId;
let n = 0;
const dir = (label: string) => { const d = path.join(tmp, `${label}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5f4c1d40000000049454e44ae426082', 'hex');

function repo(): string {
  const r = dir('repo');
  g(r, 'init', '-q', '-b', 'main');
  g(r, 'config', 'user.name', 'Aiko'); g(r, 'config', 'user.email', 'aiko@example.com');
  fs.writeFileSync(path.join(r, 'README.md'), '# app\n');
  g(r, 'add', '-A'); g(r, 'commit', '-q', '-m', 'init');
  return r;
}
const labeo = (dataRoot: string) => composeHeadless({
  dataRoot, supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, graceMs: 2000, autoSchedule: true,
  adapters: () => [createFakeAdapter({ profile: 'live', graceMs: 1000 })],
  knownExecutables: { 'fake-agent': FAKE_AGENT },
});

describe('chat attachments', () => {
  it('saved under runs/<runId>/attachments with relative paths in activity.jsonl, and reloaded after a restart', async () => {
    const dataRoot = dir('data');
    const a = labeo(dataRoot);
    await a.setApiKey(FAKE, 'sk-fake-attach-key-0123456789');
    await a.agentPanel.refresh(FAKE);
    const p = await a.projects.add(repo());
    if (!p.ok) throw new Error('add failed');

    // Staged as the composer would: a pasted image (no name) and a dropped text file.
    const img = a.attachments.stageBytes('', 'image/png', new Uint8Array(PNG), 0);
    const md = a.attachments.stageBytes('notes.md', 'text/markdown', new TextEncoder().encode('# notes'), 1);
    expect(img.rejected).toEqual([]);
    expect(md.staged[0]).toMatchObject({ name: 'notes.md', kind: 'text', size: 7 });
    const tokens = [...img.staged, ...md.staged].map((s) => s.token);
    expect(a.attachments.stagedDataUrl(tokens[0]!)).toMatch(/^data:image\/png;base64,/);

    const r = a.taskView.create({ projectId: p.value.id, agentId: FAKE, title: '', instruction: 'scenario:write-files', ruleSetIds: [], start: true, attachments: tokens });
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    const id = r.value;
    await a.scheduler.idle();
    const runId = a.taskView.get(id)!.task.runIds[0]! as RunId;

    // On disk: copies inside the run's folder; the staging copies are gone.
    const attDir = path.join(dataRoot, 'runs', runId, 'attachments');
    expect(fs.readdirSync(attDir)).toHaveLength(2);
    expect(fs.readdirSync(attDir)).toEqual(expect.arrayContaining([expect.stringMatching(/^pasted-image-.*\.png$/), 'notes.md']));
    expect(fs.readFileSync(path.join(attDir, 'notes.md'), 'utf8')).toBe('# notes');
    expect(fs.readdirSync(path.join(dataRoot, 'attachments-staging'))).toEqual([]);

    // activity.jsonl: relative paths only, on the first run's start line.
    const raw = fs.readFileSync(path.join(dataRoot, 'runs', runId, 'activity.jsonl'), 'utf8');
    expect(raw).not.toContain(dataRoot.replace(/\\/g, '\\\\'));
    const start = a.taskView.activity(id).find((l) => l.text === 'Started.');
    expect(start?.attachments?.map((x) => [x.path.startsWith('attachments/'), x.kind])).toEqual([[true, 'image'], [true, 'text']]);

    // A follow-up with one more file: on the user's message line of the new run.
    const extra = a.attachments.stageBytes('data.csv', 'text/csv', new TextEncoder().encode('a,b\n1,2'), 0);
    expect(a.taskView.followUp(id, 'scenario:write-files', extra.staged.map((s) => s.token))).toBe(true);
    await a.scheduler.idle();
    const run2 = a.taskView.get(id)!.task.runIds[1]! as RunId;
    const user = a.taskView.activity(id).find((l) => l.runId === run2 && l.source === 'user');
    expect(user?.attachments).toEqual([{ name: 'data.csv', size: 7, kind: 'text', mime: 'text/csv', path: 'attachments/data.csv' }]);
    a.close();

    // Restart on the same data folder: the chat comes back with its attachments; the bubble's image is served.
    const b = labeo(dataRoot);
    const again = b.taskView.activity(id as TaskId);
    expect(again.find((l) => l.text === 'Started.')?.attachments).toEqual(start?.attachments);
    expect(again.find((l) => l.runId === run2 && l.source === 'user')?.attachments).toEqual(user?.attachments);
    const imgPath = start!.attachments![0]!.path;
    expect(b.attachments.savedDataUrl(runId, imgPath)).toBe(`data:image/png;base64,${PNG.toString('base64')}`);
    // Only `attachments/<file>` inside that run: no escaping the folder, no other run's ids.
    expect(b.attachments.savedDataUrl(runId, '../activity.jsonl')).toBeNull();
    expect(b.attachments.savedDataUrl(runId, 'attachments/../../x.png')).toBeNull();
    expect(b.attachments.savedDataUrl('..', imgPath)).toBeNull();

    // Through IPC: the preview is served only for a run of that chat.
    const ui: UiPorts = { version: '0', locale: 'en', testAgents: true, pickFolder: async () => null, pickCreateParent: async () => null, pickFiles: async () => [], pickProjectFiles: async () => [], openPath: async () => true, openExternal: async () => true };
    const h = buildHandlers(b, ui);
    expect(await dispatch(h, 'attachments:preview', { taskId: id, runId, path: imgPath })).toMatchObject({ ok: true, value: expect.stringMatching(/^data:image\/png/) });
    expect(await dispatch(h, 'attachments:preview', { taskId: 'other-task', runId, path: imgPath })).toEqual({ ok: true, value: null });
    b.close();
  });

  it('refuses files over 20 MB, unsupported types and an 11th file; the picker stages only what passes', async () => {
    const dataRoot = dir('data');
    const a = labeo(dataRoot);
    const src = dir('src');
    const big = path.join(src, 'big.png');
    fs.writeFileSync(big, Buffer.alloc(ATTACH_MAX_BYTES + 1));
    const ok = path.join(src, 'ok.json');
    fs.writeFileSync(ok, '{}');
    const exe = path.join(src, 'tool.exe');
    fs.writeFileSync(exe, 'MZ');
    const r = a.attachments.stageFiles([big, ok, exe], 0);
    expect(r.staged.map((s) => s.name)).toEqual(['ok.json']);
    expect(r.rejected).toEqual([{ name: 'big.png', reason: 'too-large' }, { name: 'tool.exe', reason: 'unsupported' }]);
    expect(a.attachments.stageBytes('x.txt', 'text/plain', new Uint8Array(1), 10).rejected).toEqual([{ name: 'x.txt', reason: 'too-many' }]);
    // Through IPC the bytes themselves are capped before a handler runs.
    const ui: UiPorts = { version: '0', locale: 'en', testAgents: true, pickFolder: async () => null, pickCreateParent: async () => null, pickFiles: async () => [big, ok], pickProjectFiles: async () => [], openPath: async () => true, openExternal: async () => true };
    const h = buildHandlers(a, ui);
    expect(await dispatch(h, 'attachments:stage', { name: 'b.png', mime: 'image/png', bytes: new Uint8Array(ATTACH_MAX_BYTES + 1), already: 0 })).toMatchObject({ ok: false, error: { kind: 'invalid-request' } });
    const picked = await dispatch(h, 'attachments:pick', { already: 0 });
    expect(picked).toMatchObject({ ok: true, value: { staged: [{ name: 'ok.json', kind: 'text' }], rejected: [{ name: 'big.png', reason: 'too-large' }] } });
    // Removing a chip drops the staged copy.
    if (!picked.ok) throw new Error('pick failed');
    const token = (picked.value as unknown as { staged: { token: string }[] }).staged[0]!.token;
    expect(await dispatch(h, 'attachments:discard', { token })).toEqual({ ok: true, value: true });
    expect(fs.existsSync(path.join(dataRoot, 'attachments-staging', token))).toBe(false);
    a.close();
  });
});
