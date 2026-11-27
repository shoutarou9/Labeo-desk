// Deleting a chat: a running chat is stopped first; then Labeo's own records (task, runs with session ids, decisions,
// workspace record) and Labeo's own files (runs/<runId>/, checkpoints/<taskId>/) go. The project folder is untouched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openDatabase, migrate } from '../../infra/db/database';
import { createUnitOfWork } from '../../infra/db/unit-of-work';
import { createActivityLog } from '../../infra/activity/activity-log';
import { createCheckpointStore } from '../../infra/checkpoints/checkpoint-store';
import { createTaskOrganizationStore } from '../../infra/db/task-organization-store';
import { createTaskSeenStore } from '../../infra/db/task-seen-store';
import { removeInside } from '../../infra/fs/remove-inside';
import { ReviewService } from '../review/review-service';
import { TaskViewService } from './task-view-service';
import type { IsoTimestamp, RunId, TaskId } from '../../core/types/primitives';
import type { Run, Task } from '../../core/types/task';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-delete-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const at = '2026-11-24T10:00:00.000Z' as IsoTimestamp;
let n = 0;

function setup() {
  const root = path.join(tmp, `case-${++n}`);
  const data = path.join(root, 'labeo-data');
  const project = path.join(root, 'my project');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'README.md'), '# keep me\n');
  fs.mkdirSync(path.join(project, 'runs'), { recursive: true }); // a project folder that happens to look like Labeo's
  fs.writeFileSync(path.join(project, 'runs', 'r1.txt'), 'project file');
  const db = openDatabase(':memory:');
  migrate(db);
  const clock = { now: () => at };
  const uow = createUnitOfWork(db, clock);
  const runsDir = path.join(data, 'runs');
  const activity = createActivityLog({ runsDir, redact: (s) => s, now: clock.now });
  const checkpoints = createCheckpointStore({ root: path.join(data, 'checkpoints'), now: clock.now });
  const live = new Set<string>();
  const cancelled: string[] = [];
  const orchestrator = {
    answer: async () => false,
    stop: async () => true,
    // Cancelling ends the process; the orchestrator then marks the task cancelled.
    cancel: async (runId: RunId) => {
      cancelled.push(runId);
      live.delete(runId);
      uow.transaction((tx) => { const t = tx.tasks.get('t1' as TaskId)!; tx.tasks.put({ ...t, state: { status: 'cancelled', since: at, by: 'user', reason: 'cancelled-by-user' } }, tx.tasks.revisionOf(t.id)); });
    },
    isLive: (runId: RunId) => live.has(runId),
  };
  const svc = new TaskViewService({
    uow: uow as never, clock, ids: { next: () => 'x' } as never, adapters: { get: () => null }, orchestrator,
    review: new ReviewService({ uow: uow as never, clock, ids: { next: () => 'x' } as never }),
    activity, checkpoints, seen: createTaskSeenStore(db), org: createTaskOrganizationStore(db),
    capabilitiesOf: () => null, release: async () => {}, kick: () => {},
  } as never);

  const addChat = (id: string, running: boolean) => {
    const runId = `${id}-r1` as RunId;
    uow.transaction((tx) => {
      if (!tx.projects.get('p1' as never)) tx.projects.put({ id: 'p1', name: 'p', repoRoot: project, hasGit: false, defaultBaseBranch: 'main', ruleSetIds: [], workspaceSetup: { copyIgnoredFiles: [], setupCommand: null }, preview: { kind: 'none' }, folderGrants: [], createdAt: at } as never, null);
      tx.workspaces.put({ id: `${id}-w`, taskId: id, path: project, branch: '', baseBranch: 'main', state: { status: 'in-use', since: at } } as never, null);
      tx.tasks.put({ id, projectId: 'p1', title: id, instruction: 'hai', agentId: 'a', origin: { kind: 'user' }, baseBranch: 'main', extraRuleSetIds: [], permissions: {}, folderGrants: [], retryPolicy: {}, priority: 'normal', createdAt: at, runIds: [runId], revision: 1, state: running ? { status: 'running', since: at, runId, workspaceId: `${id}-w` } : { status: 'review', since: at, workspaceId: `${id}-w` } } as unknown as Task, null);
      tx.runs.put({ id: runId, taskId: id, agentId: 'a', sequence: 1, purpose: 'first', workspaceId: `${id}-w`, startedWith: { capabilities: { resumeSession: 'yes' } }, transcriptFile: '', state: running ? { status: 'running', since: at, pid: 1, sessionRef: 'sess-secret', lastEventAt: at } : { status: 'succeeded', since: at, result: { kind: 'no-changes' }, sessionRef: 'sess-secret', usage: null } } as unknown as Run, null);
      tx.decisions.put({ id: `${id}-d1`, taskId: id, origin: { kind: 'agent-live', runId, token: 'x' }, prompt: { kind: 'question', text: 'q', suggestedAnswers: [] }, explanation: null, status: { state: 'answered', at }, createdAt: at } as never, null);
    });
    activity.append({ runId, taskId: id as TaskId, kind: 'message', source: 'user', text: 'hai', paths: [], step: null });
    fs.mkdirSync(path.join(data, 'checkpoints', id, 'turn-1'), { recursive: true });
    fs.writeFileSync(path.join(data, 'checkpoints', id, 'turn-1', 'blob-original'), 'saved original');
    if (running) live.add(runId);
    return runId;
  };
  return { svc, uow, data, project, addChat, cancelled, live };
}

describe('delete chat', () => {
  it('removes the chat, its runs (session ids), decisions, activity and checkpoints; other chats and the project stay', async () => {
    const { svc, uow, data, project, addChat } = setup();
    const r1 = addChat('t1', false);
    const r2 = addChat('t2', false);
    expect(fs.existsSync(path.join(data, 'runs', r1, 'activity.jsonl'))).toBe(true);
    expect(svc.list().map((x) => x.id).sort()).toEqual(['t1', 't2']);

    expect(await svc.remove('t1' as TaskId)).toBe(true);

    expect(svc.list().map((x) => x.id)).toEqual(['t2']);
    uow.transaction((tx) => {
      expect(tx.tasks.get('t1' as TaskId)).toBeNull();
      expect(tx.runs.get(r1)).toBeNull(); // the session id lived here
      expect(tx.decisions.listByTask('t1' as TaskId)).toEqual([]);
      expect(tx.workspaces.get('t1-w' as never)).toBeNull();
      expect(tx.runs.get(r2)).not.toBeNull();
    });
    expect(fs.existsSync(path.join(data, 'runs', r1))).toBe(false);
    expect(fs.existsSync(path.join(data, 'checkpoints', 't1'))).toBe(false);
    expect(fs.existsSync(path.join(data, 'runs', r2, 'activity.jsonl'))).toBe(true);
    expect(fs.existsSync(path.join(data, 'checkpoints', 't2'))).toBe(true);
    // The project folder is untouched, even a file named like the run.
    expect(fs.readFileSync(path.join(project, 'README.md'), 'utf8')).toBe('# keep me\n');
    expect(fs.readFileSync(path.join(project, 'runs', 'r1.txt'), 'utf8')).toBe('project file');
  });

  it('stops a running chat first, then deletes it', async () => {
    const { svc, uow, data, addChat, cancelled, live } = setup();
    const r1 = addChat('t1', true);
    expect(await svc.remove('t1' as TaskId)).toBe(true);
    expect(cancelled).toEqual([r1]);
    expect(live.size).toBe(0);
    expect(uow.transaction((tx) => tx.tasks.get('t1' as TaskId))).toBeNull();
    expect(fs.existsSync(path.join(data, 'runs', r1))).toBe(false);
  });

  it('an unknown chat is a no-op', async () => {
    const { svc } = setup();
    expect(await svc.remove('nope' as TaskId)).toBe(false);
  });
});

describe('removeInside (the only file deletion a chat delete does)', () => {
  it('removes a direct child of the root and refuses anything that could leave it', () => {
    const root = path.join(tmp, 'root');
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(path.join(root, 'abc-1'), { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'x');
    for (const bad of ['..', '../outside', 'a/b', 'a\\b', '.', '', 'C:\\x', '..\\outside']) expect(removeInside(root, bad), bad).toBe(false);
    expect(fs.existsSync(path.join(outside, 'keep.txt'))).toBe(true);
    expect(removeInside(root, 'abc-1')).toBe(true);
    expect(fs.existsSync(path.join(root, 'abc-1'))).toBe(false);
    expect(fs.existsSync(root)).toBe(true);
  });
});
