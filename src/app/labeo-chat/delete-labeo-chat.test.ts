// Deleting a Labeo chat: a live run in one of its sessions is stopped first; then the chat, its messages and its
// sessions go, with their checkpoint refs (refs/labeo/checkpoints/<session>/*). Project files, the user's branch, index,
// HEAD and commits stay exactly as they were.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { openDatabase, migrate } from '../../infra/db/database';
import { createUnitOfWork } from '../../infra/db/unit-of-work';
import { createActivityLog } from '../../infra/activity/activity-log';
import { createCheckpointStore } from '../../infra/checkpoints/checkpoint-store';
import { createTaskOrganizationStore } from '../../infra/db/task-organization-store';
import { createTaskSeenStore } from '../../infra/db/task-seen-store';
import { createLabeoChatStore } from '../../infra/db/labeo-chat-store';
import { ReviewService } from '../review/review-service';
import { TaskViewService } from '../task-view/task-view-service';
import { LabeoChatService } from './labeo-chat-service';
import type { AgentAdapter } from '../../core/types/adapter';
import type { Project } from '../../core/types/project';
import type { AbsolutePath, AgentId, BranchName, IsoTimestamp, ProjectId, RunId, TaskId, WorkspaceId } from '../../core/types/primitives';
import type { Run } from '../../core/types/task';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-del-chat-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const at = '2026-11-24T10:00:00.000Z' as IsoTimestamp;
const A = 'agent-a' as AgentId;
const P = 'p1' as ProjectId;
let n = 0;

function setup() {
  const root = path.join(tmp, `case-${++n}`);
  const data = path.join(root, 'labeo-data');
  const project = path.join(root, 'project');
  fs.mkdirSync(project, { recursive: true });
  const g = (...a: string[]) => execFileSync('git', ['-C', project, ...a], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  g('init', '-q'); g('config', 'user.name', 't'); g('config', 'user.email', 't@example.invalid'); g('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(project, 'README.md'), '# keep me\n');
  g('add', '-A'); g('commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(project, 'staged.txt'), 'staged\n'); g('add', 'staged.txt');
  fs.writeFileSync(path.join(project, 'untracked.txt'), 'untracked\n');

  const db = openDatabase(':memory:');
  migrate(db);
  let seq = 0;
  const clock = { now: () => new Date(Date.parse(at) + ++seq * 1000).toISOString() as IsoTimestamp };
  const ids = { next: <T extends string>() => `id-${n}-${++seq}` as T };
  const uow = createUnitOfWork(db, clock);
  const activity = createActivityLog({ runsDir: path.join(data, 'runs'), redact: (s) => s, now: clock.now });
  const checkpoints = createCheckpointStore({ root: path.join(data, 'checkpoints'), now: clock.now });
  const store = createLabeoChatStore(db);
  const agents = [{ id: A, displayName: 'Agent', mark: 'generic', mentions: ['agent'] } as unknown as AgentAdapter];
  const live = new Set<string>();
  /** What happened, in order: lets a test check the run was stopped before anything was deleted. */
  const log: string[] = [];
  const orchestrator = {
    answer: async () => false, stop: async () => true, isLive: (r: RunId) => live.has(r),
    cancel: async (runId: RunId) => {
      log.push(`cancel:${runId}:chat-present=${store.list().length > 0}`);
      live.delete(runId);
      uow.transaction((tx) => {
        const run = tx.runs.get(runId)!;
        const t = tx.tasks.get(run.taskId)!;
        tx.tasks.put({ ...t, state: { status: 'cancelled', since: at, by: 'user', reason: 'cancelled-by-user' } } as never, tx.tasks.revisionOf(t.id));
      });
    },
  };
  const taskView = new TaskViewService({
    uow: uow as never, clock, ids, adapters: { get: (id: AgentId) => agents.find((a) => a.id === id) ?? null }, orchestrator,
    review: new ReviewService({ uow: uow as never, clock, ids } as never),
    activity, checkpoints, seen: createTaskSeenStore(db), org: createTaskOrganizationStore(db),
    capabilitiesOf: () => null, release: async () => {}, kick: () => {},
  } as never);
  const labeo = new LabeoChatService({ uow: uow as never, clock, ids, store, adapters: () => agents, usable: () => true, taskView, activity, implementationAgent: () => A });
  uow.transaction((tx) => tx.projects.put({
    id: P, name: 'proj', repoRoot: project as AbsolutePath, hasGit: true, defaultBaseBranch: 'main' as BranchName, ruleSetIds: [],
    workspaceSetup: { copyIgnoredFiles: [], setupCommand: null }, preview: { kind: 'none' }, folderGrants: [], createdAt: at,
  } as unknown as Project, null));

  const send = async (chatId: string | null, text: string) => {
    const r = await labeo.send({ chatId, projectId: P, text, attachments: [], attachmentNames: [], agent: 'auto' });
    if (!r.ok) throw new Error(r.error);
    await r.value.done;
    return r.value.chatId;
  };
  const sessionOf = (chatId: string) => labeo.get(chatId)!.items.flatMap((i) => (i.kind === 'handoff' ? [i.childTaskId] : []))[0]!;
  /** Plays a run of the session that edits nothing but takes a checkpoint (a hidden ref in the project's repo). */
  const playRun = async (taskId: TaskId, running: boolean) => {
    const runId = `run-${n}-${++seq}` as RunId;
    const ws = `ws-${n}` as WorkspaceId;
    uow.transaction((tx) => {
      const t = tx.tasks.get(taskId)!;
      tx.runs.put({ id: runId, taskId, agentId: A, sequence: t.runIds.length + 1, purpose: 'first', workspaceId: ws, startedWith: { capabilities: { resumeSession: 'no' } }, transcriptFile: '',
        state: running ? { status: 'running', since: at, pid: 1, sessionRef: null, lastEventAt: at } : { status: 'succeeded', since: at, result: { kind: 'no-changes' }, sessionRef: null, usage: null } } as unknown as Run, null);
      tx.tasks.put({ ...t, runIds: [...t.runIds, runId], state: running ? { status: 'running', since: at, runId, workspaceId: ws } : { status: 'review', since: at, workspaceId: ws } } as never, tx.tasks.revisionOf(taskId));
    });
    activity.append({ runId, taskId, kind: 'message', source: 'agent-stream', text: 'reply', paths: [], step: null });
    await checkpoints.beginTurn(taskId, runId, project as AbsolutePath);
    if (running) live.add(runId);
    return runId;
  };
  const gitState = () => [g('rev-parse', 'HEAD'), g('branch', '--list'), g('status', '--porcelain'), g('log', '--oneline', '--branches', '--tags'), g('ls-files', '--stage')];
  const files = () => Object.fromEntries(['README.md', 'staged.txt', 'untracked.txt'].map((f) => [f, fs.readFileSync(path.join(project, f), 'utf8')]));
  return { labeo, taskView, store, send, sessionOf, playRun, g, gitState, files, log, live, data };
}

describe('delete a Labeo chat', () => {
  it('removes the chat, its messages, its session and the session\'s checkpoint refs; project files and git state are untouched', async () => {
    const s = setup();
    const keep = await s.send(null, 'another chat');
    const chatId = await s.send(null, 'API図鑑を久しぶりに触っていこうかと思います。');
    const session = s.sessionOf(chatId);
    await s.playRun(session, false);
    await s.playRun(s.sessionOf(keep), false);
    expect(s.g('for-each-ref', '--format=%(refname)', `refs/labeo/checkpoints/${session}`)).not.toBe('');
    const before = { git: s.gitState(), files: s.files() };

    expect(await s.labeo.remove(chatId)).toEqual([session]);

    expect(s.store.get(chatId)).toBeNull();
    expect(s.labeo.get(chatId)).toBeNull();
    expect(s.labeo.list().map((c) => c.id)).toEqual([keep]);
    expect(s.taskView.get(session)).toBeNull();
    expect(s.g('for-each-ref', '--format=%(refname)', `refs/labeo/checkpoints/${session}`)).toBe('');
    expect(fs.existsSync(path.join(s.data, 'checkpoints', session))).toBe(false);
    // The other chat keeps its session and its checkpoint.
    expect(s.taskView.get(s.sessionOf(keep))).not.toBeNull();
    expect(s.g('for-each-ref', '--format=%(refname)', `refs/labeo/checkpoints/${s.sessionOf(keep)}`)).not.toBe('');
    // Never a project file, branch, index entry, HEAD or commit.
    expect({ git: s.gitState(), files: s.files() }).toEqual(before);
  });

  it('stops an active run first, then deletes', async () => {
    const s = setup();
    const chatId = await s.send(null, 'hello');
    const session = s.sessionOf(chatId);
    const runId = await s.playRun(session, true);

    expect(await s.labeo.remove(chatId)).toEqual([session]);

    expect(s.log).toEqual([`cancel:${runId}:chat-present=true`]); // stopped while the chat still existed
    expect(s.live.size).toBe(0);
    expect(s.store.get(chatId)).toBeNull();
    expect(s.taskView.get(session)).toBeNull();
    expect(s.g('for-each-ref', 'refs/labeo')).toBe('');
  });

  it('keeps the chat when its run cannot be stopped', async () => {
    const s = setup();
    const chatId = await s.send(null, 'hello');
    const session = s.sessionOf(chatId);
    const runId = await s.playRun(session, true);
    // The run keeps going: cancel does nothing.
    (s.taskView as unknown as { d: { orchestrator: { cancel: () => Promise<void> } } }).d.orchestrator.cancel = async () => {};

    expect(await s.labeo.remove(chatId)).toBeNull();
    expect(s.store.get(chatId)).not.toBeNull();
    expect(s.taskView.get(session)).not.toBeNull();
    expect(s.live.has(runId)).toBe(true);
  });

  it('an unknown chat deletes nothing', async () => {
    const s = setup();
    const chatId = await s.send(null, 'hello');
    expect(await s.labeo.remove('nope')).toBeNull();
    expect(s.store.get(chatId)).not.toBeNull();
  });
});
