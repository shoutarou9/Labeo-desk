// New chats take Settings → Edit mode: main pins it through TaskViewService's onCreated, before the scheduler can
// start the first run. A project's old composer pick no longer decides a new chat's mode; existing chats keep theirs.
import { describe, expect, it } from 'vitest';
import { openDatabase, migrate } from '../../infra/db/database';
import { createUnitOfWork } from '../../infra/db/unit-of-work';
import { createChatApprovalsStore } from '../../infra/db/chat-approvals-store';
import { createTaskOrganizationStore } from '../../infra/db/task-organization-store';
import { createTaskSeenStore } from '../../infra/db/task-seen-store';
import type { EditMode } from '../../core/policy/approvals';
import type { IsoTimestamp } from '../../core/types/primitives';
import { TaskViewService } from './task-view-service';

const at = '2026-11-26T10:00:00.000Z' as IsoTimestamp;

function setup(settingsDefault: EditMode) {
  const db = openDatabase(':memory:');
  migrate(db);
  const clock = { now: () => at };
  const uow = createUnitOfWork(db, clock);
  uow.transaction((tx) => { tx.projects.put({ id: 'p1', name: 'demo', repoRoot: 'D:\\demo', hasGit: false, defaultBaseBranch: 'main', ruleSetIds: [], workspaceSetup: { copyIgnoredFiles: [], setupCommand: null }, preview: { kind: 'none' }, folderGrants: [], createdAt: at } as never, null); });
  const approvals = createChatApprovalsStore(db);
  const order: string[] = [];
  let n = 0;
  const svc = new TaskViewService({
    uow: uow as never, clock, ids: { next: () => `t${++n}` } as never, adapters: { get: () => ({}) as never }, orchestrator: {} as never,
    review: {} as never, activity: {} as never, checkpoints: {} as never, seen: createTaskSeenStore(db), org: createTaskOrganizationStore(db),
    capabilitiesOf: () => null, release: async () => {},
    kick: () => order.push('kick'),
    onCreated: (taskId: string) => { order.push('created'); approvals.pinMode(taskId, settingsDefault); },
  } as never);
  const create = () => {
    const r = svc.create({ projectId: 'p1' as never, agentId: 'a1' as never, title: 'x', instruction: 'do it', ruleSetIds: [], start: true } as never);
    if (!r.ok) throw new Error('create failed');
    return r.value as string;
  };
  return { approvals, order, create };
}

describe('new chats use the Settings edit mode', () => {
  it('pins the Settings default before the scheduler is kicked, over the project\'s old pick', () => {
    const { approvals, order, create } = setup('ask');
    approvals.setMode('old', 'p1', 'auto-edit'); // an existing chat whose mode was picked with the old chip
    const id = create();
    expect(order).toEqual(['created', 'kick']);
    expect(approvals.modeFor(id, 'p1', 'auto-edit')).toBe('ask');
    expect(approvals.modeFor('old', 'p1', 'ask')).toBe('auto-edit');
  });

  it('follows the default as it changes in Settings', () => {
    const a = setup('auto-edit');
    expect(a.approvals.modeFor(a.create(), 'p1', 'ask')).toBe('auto-edit');
    const b = setup('ask');
    expect(b.approvals.modeFor(b.create(), 'p1', 'auto-edit')).toBe('ask');
  });
});
