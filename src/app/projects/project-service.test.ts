import { describe, expect, it } from 'vitest';
import type { Project } from '../../core/types/project';
import { ProjectService } from './project-service';

function service() {
  const rows = new Map<string, { rev: number; p: Project }>();
  let n = 0;
  const tx = {
    projects: {
      list: () => [...rows.values()].map((r) => r.p),
      revisionOf: (id: string) => rows.get(id)?.rev ?? null,
      put: (p: Project, expected: number | null) => {
        const cur = rows.get(p.id)?.rev ?? null;
        if (cur !== expected) return { ok: false as const, error: { kind: 'stale' as const } };
        rows.set(p.id, { rev: (cur ?? 0) + 1, p });
        return { ok: true as const, value: undefined };
      },
    },
    appendEvent: () => {},
  };
  const svc = new ProjectService({
    uow: { transaction: <T>(fn: (tx: never) => T) => fn(tx as never), write: <T>(fn: (tx: never) => T) => Promise.resolve(fn(tx as never)) },
    repos: { inspect: async () => ({ kind: 'not-a-repo' as const }) },
    clock: { now: () => '2026-01-01T00:00:00.000Z' as never },
    ids: { next: () => `p${++n}` as never },
    folders: { resolveDir: (p) => p },
  });
  return { svc, rows };
}

describe('ProjectService loose mark', () => {
  it('marks only the chats project, and stamps an existing folder of the same path', async () => {
    const { svc, rows } = service();
    const created = await svc.add('C:\\Labeo\\chats', true);
    expect(created.ok && created.value.loose).toBe(true);
    expect(created.ok && created.value.name).toBe('chats');

    const again = await svc.add('C:\\Labeo\\chats', true);
    expect(again).toEqual({ ok: false, error: { kind: 'already-added', projectId: 'p1' } });
    expect(rows.get('p1')?.p.loose).toBe(true);

    const plain = await svc.add('C:\\shop');
    expect(plain.ok && plain.value.loose).toBeUndefined();

    const stamped = await svc.add('C:\\shop', true);
    expect(stamped).toEqual({ ok: false, error: { kind: 'already-added', projectId: 'p2' } });
    expect(rows.get('p2')?.p.loose).toBe(true);
  });
});
