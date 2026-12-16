import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { McpCallId, RunId, TaskId } from '../../core/types/primitives';
import { createSkillStore } from '../../infra/skills/skill-store';
import { LabeoMcpService } from './labeo-mcp-service';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-skill-tools-'));
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const taskId = 'task-1' as TaskId;
const ctx = { callId: 'call-1' as McpCallId, runId: 'run-1' as RunId, taskId };

function service(chat: { id: string; title: string } | null, title = '直接のタスク') {
  const root = fs.mkdtempSync(path.join(tmp, 'vault-'));
  const store = createSkillStore({ root, now: () => '2026-12-13T15:00:00.000Z' });
  const lines: string[] = [];
  const svc = new LabeoMcpService({
    uow: { transaction: <T>(fn: (tx: never) => T) => fn({ runs: { get: () => ({ taskId, state: { status: 'running' } }) }, tasks: { get: () => ({ title }) } } as never), write: <T>(fn: (tx: never) => T) => Promise.resolve(fn({ runs: { get: () => ({ taskId, state: { status: 'running' } }) }, tasks: { get: () => ({ title }) } } as never)) },
    clock: { now: () => '2026-12-14T00:00:00.000Z' as never },
    ids: { next: () => 'id' as never },
    live: { publish() {} },
    transcript: (_r, line) => { lines.push(line); },
    skills: store,
    chatOf: () => chat,
  });
  return { store, svc, lines };
}

describe('skill history tools', () => {
  it('reads and restores the vault on disk, and records the Labeo chat rather than the run snapshot', async () => {
    const { store, svc, lines } = service({ id: 'chat-9', title: '色の相談' });
    store.create({ name: 'make-note', description: 'first', body: 'version one' }, { what: '作成', why: '初回', chat: { id: 'chat-9', title: '色の相談' } });
    store.update('make-note', { description: 'second', body: 'version two' }, { what: '更新', why: '理由', chat: { id: 'chat-9', title: '色の相談' } });
    const listed = await svc.handle(ctx, { tool: 'labeo_skill_history', input: { name: 'make-note' } });
    expect(listed.ok).toBe(true);
    if (!listed.ok || listed.value.tool !== 'labeo_skill_history') throw new Error('expected history');
    expect(listed.value.versions).toEqual([{ name: '20261214-000000-001.md', at: '2026-12-14 00:00:00 JST' }]);
    expect(listed.value.changelog).toContain('更新');
    expect(listed.value.changelog).not.toContain('version one');
    const restored = await svc.handle(ctx, { tool: 'labeo_restore_skill', input: { name: 'make-note', version: '20261214-000000-001.md' } });
    expect(restored).toEqual({ ok: true, value: { tool: 'labeo_restore_skill', name: 'make-note', version: '20261214-000000-001.md' } });
    expect(store.read('make-note')?.body).toBe('version one');
    expect(store.history('make-note')?.changelog).toContain('復元（20261214-000000-001.md へ、ユーザーの依頼で）');
    expect(store.history('make-note')?.changelog).toContain('色の相談 (chat-9)');
    expect(lines).toEqual(['labeo_skill_history make-note', 'labeo_restore_skill make-note 20261214-000000-001.md']);
  });

  it('uses the task title when the run is not a Labeo chat, and rejects a version outside history', async () => {
    const { store, svc } = service(null, '直接のタスク');
    store.create({ name: 'make-note', description: 'd', body: 'body' }, { what: '作成', why: '理由', chat: { id: 'x', title: 't' } });
    store.update('make-note', { description: 'd', body: 'next' }, { what: '更新', why: '理由', chat: { id: 'x', title: 't' } });
    const missing = await svc.handle(ctx, { tool: 'labeo_skill_history', input: { name: 'nope' } });
    expect(missing).toEqual({ ok: false, error: { kind: 'not-found', detail: 'skill nope' } });
    const bad = await svc.handle(ctx, { tool: 'labeo_restore_skill', input: { name: 'make-note', version: '20261214-000000-009.md' } });
    expect(bad).toEqual({ ok: false, error: { kind: 'not-found', detail: 'version 20261214-000000-009.md' } });
    await svc.handle(ctx, { tool: 'labeo_restore_skill', input: { name: 'make-note', version: '20261214-000000-001.md' } });
    expect(store.history('make-note')?.changelog).toContain('直接のタスク (task-1)');
  });
});
