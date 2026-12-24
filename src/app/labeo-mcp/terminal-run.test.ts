import { describe, expect, it } from 'vitest';
import type { McpCallId, RunId, TaskId } from '../../core/types/primitives';
import { parseCall } from '../../infra/mcp/schemas';
import { LabeoMcpService } from './labeo-mcp-service';

const taskId = 'task-1' as TaskId;
const ctx = { callId: 'call-1' as McpCallId, runId: 'run-1' as RunId, taskId };

function service(workspacePath: string | null) {
  const runs: { command: string; cwd: string; title: string | null }[] = [];
  const svc = new LabeoMcpService({
    uow: {
      transaction: <T>(fn: (tx: never) => T) => fn({
        runs: { get: () => ({ taskId, workspaceId: 'w1', state: { status: 'running' } }) },
        workspaces: { get: () => (workspacePath ? { path: workspacePath } : null) },
        tasks: { get: () => ({ title: 't' }) },
      } as never),
      write: <T>(fn: (tx: never) => T) => Promise.resolve(fn({} as never)),
    },
    clock: { now: () => '2026-12-14T00:00:00.000Z' as never },
    ids: { next: () => 'id' as never },
    live: { publish() {} },
    skills: { history: () => null, restore: () => ({ ok: false, error: 'not-found' }) },
    chatOf: () => null,
    onTerminalRun: (e) => { runs.push(e); },
  });
  return { svc, runs };
}

describe('labeo_run_in_terminal', () => {
  it('parses command, optional cwd and title', () => {
    expect(parseCall('labeo_run_in_terminal', { command: 'npm run dev' })).toEqual({
      ok: true, call: { tool: 'labeo_run_in_terminal', input: { command: 'npm run dev', cwd: null, title: null } },
    });
    expect(parseCall('labeo_run_in_terminal', { command: '' }).ok).toBe(false);
    expect(parseCall('labeo_run_in_terminal', { command: 'x', extra: 1 }).ok).toBe(false);
  });

  it('defaults cwd to the task workspace and returns immediately', async () => {
    const { svc, runs } = service('C:\\shop');
    const r = await svc.handle(ctx, { tool: 'labeo_run_in_terminal', input: { command: 'npm run dev', cwd: null, title: 'dev' } });
    expect(r).toEqual({ ok: true, value: { tool: 'labeo_run_in_terminal', started: true, cwd: 'C:\\shop', command: 'npm run dev' } });
    expect(runs).toEqual([{ command: 'npm run dev', cwd: 'C:\\shop', title: 'dev' }]);
  });

  it('resolves a relative cwd against the workspace', async () => {
    const { svc, runs } = service('C:\\shop');
    const r = await svc.handle(ctx, { tool: 'labeo_run_in_terminal', input: { command: 'vite', cwd: 'apps\\web', title: null } });
    expect(r.ok).toBe(true);
    if (!r.ok || r.value.tool !== 'labeo_run_in_terminal') throw new Error('expected start');
    expect(r.value.cwd.replace(/\//g, '\\').toLowerCase()).toBe('c:\\shop\\apps\\web');
    expect(runs[0]?.cwd.replace(/\//g, '\\').toLowerCase()).toBe('c:\\shop\\apps\\web');
  });

  it('keeps an absolute cwd and resolves .. against the workspace', async () => {
    const { svc } = service('C:\\shop');
    const absWin = await svc.handle(ctx, { tool: 'labeo_run_in_terminal', input: { command: 'x', cwd: 'D:/tmp', title: null } });
    expect(absWin.ok && absWin.value.tool === 'labeo_run_in_terminal' && absWin.value.cwd).toBe('D:/tmp');
    const absUnix = await svc.handle(ctx, { tool: 'labeo_run_in_terminal', input: { command: 'x', cwd: '/var/tmp', title: null } });
    expect(absUnix.ok && absUnix.value.tool === 'labeo_run_in_terminal' && absUnix.value.cwd).toBe('/var/tmp');
    const up = await svc.handle(ctx, { tool: 'labeo_run_in_terminal', input: { command: 'x', cwd: '..\\other', title: null } });
    expect(up.ok && up.value.tool === 'labeo_run_in_terminal' && up.value.cwd.replace(/\//g, '\\').toLowerCase()).toBe('c:\\other');
    const { svc: unix } = service('/home/shop');
    const unixRel = await unix.handle(ctx, { tool: 'labeo_run_in_terminal', input: { command: 'x', cwd: '../other', title: null } });
    expect(unixRel.ok && unixRel.value.tool === 'labeo_run_in_terminal' && unixRel.value.cwd).toBe('/home/other');
  });
});
